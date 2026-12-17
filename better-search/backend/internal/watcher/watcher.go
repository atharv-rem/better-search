// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// Package watcher keeps the index up to date between full indexes. Windows
// tells it which files were created, changed, renamed or deleted
// (ReadDirectoryChangesW), so nothing polls: it sleeps until a change comes
// in, applies a batch of them, and sleeps again.
//
// Events only mark paths as "dirty". Each dirty path is then looked at on
// disk: if it exists it's added or updated, if not it's removed. That way a
// rename, a delete and a re-create in quick succession all come out right
// whatever order the events arrived in.
package watcher

import (
	"encoding/binary"
	"errors"
	"log"
	"os"
	"path/filepath"
	"runtime/debug"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf16"
	"unsafe"

	"better-search/backend/internal/database"
	"better-search/backend/internal/indexer"
	"better-search/backend/internal/memory"

	"golang.org/x/sys/windows"
)

const (
	// Bytes of events Windows can hold for a drive while we're not reading:
	// past this they're dropped (recover.go then finds them). Each read is
	// handed to another goroutine to go through, so the next is asked for at
	// once.
	bufferSize = 1 << 20
	settleTime = 2 * time.Second
	retryTime  = 15 * time.Second
	idleTime   = 30 * time.Second // after the last batch, before closing the index and trimming memory
	// After events were lost, this long without losing more before the drive
	// is checked again (recover): a build or an unzip that overflows once
	// usually overflows many times, and one check after it is enough.
	recheckTime = 30 * time.Second
	maxDirty    = 200_000 // more than this and we give up tracking paths, as if events were lost

	notifyMask = windows.FILE_NOTIFY_CHANGE_FILE_NAME |
		windows.FILE_NOTIFY_CHANGE_DIR_NAME |
		windows.FILE_NOTIFY_CHANGE_SIZE |
		windows.FILE_NOTIFY_CHANGE_LAST_WRITE

	refMask = 0x0000FFFFFFFFFFFF // low 48 bits of a file reference = MFT record number
)

type watcher struct {
	dbPath       string
	settingsPath string
	ownDir       string // the app's own data folder; its writes must not be watched

	ix         atomic.Pointer[indexer.Indexer]
	settingsAt time.Time

	mu      sync.Mutex
	dirty   map[string]struct{}
	missed  map[string]bool        // drives that lost events (or had too many to keep track of)
	marks   map[string]mark        // bookmarks to save once the batch they go with is in (recover.go)
	drives  map[string]*driveState // the drives being watched
	pending bool                   // a flush is scheduled

	// Drives to check again once events stop being lost, and the timer that
	// will (recheck). Under mu.
	recheckDrives map[string]bool
	recheckTimer  *time.Timer
	// drive -> *sync.Mutex: one recovery at a time per drive.
	catching sync.Map

	// Held while a batch is applied, and for db and idle.
	procMu sync.Mutex
	// The index, kept open from one batch to the next while changes keep
	// coming (a build, a download), and closed once they stop (goIdle).
	db   *database.DB
	idle *time.Timer
}

// Run watches every indexed NTFS drive until the process is stopped. Returns
// the exit code.
func Run(dbPath, settingsPath string) int {
	// Idle most of the time: keep the heap small and give memory back.
	debug.SetGCPercent(25)
	debug.SetMemoryLimit(48 << 20)

	lockName, _ := windows.UTF16PtrFromString(filepath.Join(filepath.Dir(dbPath), "watch.lock"))
	lock, err := windows.CreateFile(lockName, windows.GENERIC_WRITE, 0, nil, windows.CREATE_ALWAYS,
		windows.FILE_ATTRIBUTE_NORMAL|windows.FILE_FLAG_DELETE_ON_CLOSE, 0)
	if err != nil {
		log.Printf("Another copy of the file watcher is already running, so this one is exiting. Details: %v", err)
		return 0
	}
	defer windows.CloseHandle(lock)

	w := &watcher{
		dbPath:       dbPath,
		settingsPath: settingsPath,
		ownDir:       strings.ToLower(filepath.Dir(dbPath)),
		dirty:        map[string]struct{}{},
		missed:       map[string]bool{},
		marks:        map[string]mark{},
		drives:       map[string]*driveState{},
	}
	w.refreshRules()

	drives, err := indexer.FixedDrives()
	if err != nil {
		log.Printf("ERROR: Couldn't list the drives to watch, so the file watcher stopped: new, changed and deleted files "+
			"won't show in search until Better Search is restarted. Details: %v", err)
		return 1
	}
	var wg sync.WaitGroup
	for _, d := range drives {
		wg.Add(1)
		go func() {
			defer wg.Done()
			w.watchDrive(d)
		}()
	}
	wg.Wait()
	return 0
}

// refreshRules rebuilds the exclusion rules if settings.json changed.
func (w *watcher) refreshRules() {
	var at time.Time
	if info, err := os.Stat(w.settingsPath); err == nil {
		at = info.ModTime()
	}
	if w.ix.Load() != nil && at.Equal(w.settingsAt) {
		return
	}
	w.settingsAt = at
	ix := indexer.New(nil, indexer.DefaultExcludedDirs, indexer.DefaultExcludedPaths, nil)
	ix.Apply(indexer.LoadOptions(w.settingsPath))
	w.ix.Store(ix)
}

// watchDrive waits for the drive's volume to be known to the index, then
// reads its change notifications forever.
func (w *watcher) watchDrive(drive string) {
	root := drive + `\`
	first := true
	for {
		volume, ok := w.volumeIndex(root)
		if !ok {
			time.Sleep(5 * time.Minute) // not indexed yet, or not NTFS
			continue
		}
		if first {
			// Once per run: look for what changed while we weren't running.
			// Changes from here on come in as events.
			first = false
			w.track(drive)
			go w.recover(drive, false)
		}
		w.readChanges(drive, volume)
		time.Sleep(retryTime)
	}
}

func (w *watcher) volumeIndex(root string) (int64, bool) {
	serial, _, err := fileID(root)
	if err != nil {
		return 0, false
	}
	db, err := database.Open(w.dbPath)
	if err != nil {
		return 0, false
	}
	defer db.Close()
	v, ok, _ := db.LookupVolume(serial)
	return v, ok
}

func (w *watcher) readChanges(drive string, volume int64) {
	root, _ := windows.UTF16PtrFromString(drive + `\`)
	h, err := windows.CreateFile(root, windows.FILE_LIST_DIRECTORY,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		log.Printf("ERROR: Couldn't start watching drive %s for file changes; trying again in %v. Until then, changes "+
			"there won't show in search. Details: %v", drive, retryTime, err)
		return
	}
	defer windows.CloseHandle(h)
	log.Printf("Watching drive %s for file changes.", drive)

	// Windows holds events only while a read is waiting or until its buffer
	// fills: going through them happens on another goroutine, so the next
	// read is asked for straight away.
	reads := make(chan []byte, 16)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for b := range reads {
			w.refreshRules()
			w.parse(drive, b)
		}
	}()
	defer func() {
		close(reads)
		<-done
	}()

	buf := make([]byte, bufferSize)
	for {
		var n uint32
		err := windows.ReadDirectoryChanges(h, &buf[0], uint32(len(buf)), true, notifyMask, &n, nil, 0)
		if errors.Is(err, windows.ERROR_NOTIFY_ENUM_DIR) || (err == nil && n == 0) {
			log.Printf("WARN: So many files changed on drive %s at once that Windows couldn't report them all; "+
				"the watcher will check for the ones it missed once things calm down.", drive)
			w.markOverflow(drive)
			continue
		}
		if err != nil {
			log.Printf("ERROR: Stopped watching drive %s for file changes after an error; trying again in %v. "+
				"Details: %v", drive, retryTime, err)
			return
		}
		reads <- append([]byte(nil), buf[:n]...)
	}
}

// parse marks the paths in one read's FILE_NOTIFY_INFORMATION records dirty.
func (w *watcher) parse(drive string, buf []byte) {
	for off := 0; ; {
		rec := buf[off:]
		if len(rec) < 12 {
			return
		}
		next := int(binary.LittleEndian.Uint32(rec[0:]))
		nameLen := int(binary.LittleEndian.Uint32(rec[8:]) / 2)
		if 12+nameLen*2 <= len(rec) {
			u := unsafe.Slice((*uint16)(unsafe.Pointer(&rec[12])), nameLen)
			w.add(drive + `\` + string(utf16.Decode(u)))
		}
		if next == 0 {
			return
		}
		off += next
	}
}

// add marks a path dirty, unless it's somewhere the index never looks.
func (w *watcher) add(path string) {
	if !w.wanted(path) {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	w.addLocked(path)
}

// wanted is false for a path somewhere the index never looks.
func (w *watcher) wanted(path string) bool {
	if strings.HasPrefix(strings.ToLower(path), w.ownDir) {
		return false
	}
	// Only the folders above it: whether the path itself is left out depends
	// on whether it's a folder, which is checked once it's looked at.
	return !w.ix.Load().Excluded(filepath.Dir(path), true)
}

// addLocked must be called with mu held.
func (w *watcher) addLocked(path string) {
	if len(w.dirty) >= maxDirty {
		w.lostOn(strings.ToUpper(filepath.VolumeName(path)))
		return
	}
	w.dirty[path] = struct{}{}
	w.schedule(settleTime)
}

func (w *watcher) markOverflow(drive string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.lostOn(drive)
	w.schedule(settleTime)
}

// recheckLater has drives recovered once no events have been lost on any
// drive for recheckTime. Must be called with mu held.
func (w *watcher) recheckLater(drives map[string]bool) {
	if w.recheckDrives == nil {
		w.recheckDrives = map[string]bool{}
	}
	for d := range drives {
		w.recheckDrives[d] = true
	}
	if w.recheckTimer == nil {
		w.recheckTimer = time.AfterFunc(recheckTime, w.recheck)
	} else {
		w.recheckTimer.Reset(recheckTime)
	}
}

func (w *watcher) recheck() {
	w.mu.Lock()
	drives := w.recheckDrives
	w.recheckDrives = nil
	w.mu.Unlock()
	for d := range drives {
		log.Printf("Drive %s has calmed down: checking it for the changes that were missed.", d)
		go w.recover(d, true)
	}
}

// schedule must be called with mu held.
func (w *watcher) schedule(after time.Duration) {
	if w.pending {
		return
	}
	w.pending = true
	time.AfterFunc(after, w.flush)
}

func (w *watcher) flush() {
	w.procMu.Lock()
	defer w.procMu.Unlock()

	// Where each journal stands, before the batch is taken: by the end of
	// the next batch, every change before it has had its event go through.
	now := map[string]mark{}
	w.mu.Lock()
	drives := make(map[string]*driveState, len(w.drives))
	for d, ds := range w.drives {
		drives[d] = ds
	}
	w.mu.Unlock()
	for d, ds := range drives {
		if m, ok := ds.sample(); ok {
			now[d] = m
		}
	}

	w.mu.Lock()
	paths := w.dirty
	missed := w.missed
	marks := w.marks
	w.dirty = map[string]struct{}{}
	w.missed = map[string]bool{}
	w.marks = map[string]mark{}
	w.pending = false
	w.mu.Unlock()

	retry := func() {
		w.mu.Lock()
		defer w.mu.Unlock()
		for p := range paths {
			w.dirty[p] = struct{}{}
		}
		for d := range missed {
			w.missed[d] = true
		}
		for d, m := range marks {
			if _, newer := w.marks[d]; !newer {
				w.marks[d] = m
			}
		}
		w.schedule(retryTime)
	}

	// A full index replaces the files table and makes our changes pointless
	// (or impossible: it holds the write lock). Keep them for after.
	if indexer.IsRunning(w.dbPath) {
		retry()
		return
	}
	err := w.apply(paths)
	if err == nil {
		err = w.openDB()
	}
	if err != nil {
		log.Printf("WARN: Couldn't save %d changed files and folders to the index; trying again in %v. Details: %v",
			len(paths), retryTime, err)
		w.closeDB() // opened again for the retry, in case it was the connection
		retry()
	} else {
		w.advance(w.db, now, marks)
		if len(missed) > 0 {
			w.mu.Lock()
			w.recheckLater(missed)
			w.mu.Unlock()
		}
	}
	// Not after every batch: while changes keep coming, a trim would only
	// throw away what the next batch, 2 s later, reads back in.
	if w.idle == nil {
		w.idle = time.AfterFunc(idleTime, w.goIdle)
	} else {
		w.idle.Reset(idleTime)
	}
}

// goIdle runs once no batch has come for idleTime: it closes the index, and
// its page cache, and gives the memory back.
func (w *watcher) goIdle() {
	w.procMu.Lock()
	defer w.procMu.Unlock()
	w.closeDB()
	memory.Trim()
}

// openDB opens the index if it isn't. Must be called with procMu held.
func (w *watcher) openDB() error {
	if w.db != nil {
		return nil
	}
	db, err := database.Open(w.dbPath)
	if err != nil {
		return err
	}
	w.db = db
	return nil
}

// closeDB must be called with procMu held.
func (w *watcher) closeDB() {
	if w.db != nil {
		w.db.Close()
		w.db = nil
	}
}

// apply brings the index in line with the disk for every dirty path. Called
// with procMu held.
func (w *watcher) apply(paths map[string]struct{}) error {
	if len(paths) == 0 {
		return nil
	}
	if err := w.openDB(); err != nil {
		return err
	}
	db := w.db

	// Folders before what's inside them.
	sorted := make([]string, 0, len(paths))
	for p := range paths {
		sorted = append(sorted, p)
	}
	sort.Slice(sorted, func(i, j int) bool {
		di, dj := strings.Count(sorted[i], `\`), strings.Count(sorted[j], `\`)
		if di != dj {
			return di < dj
		}
		return sorted[i] < sorted[j]
	})

	ch, err := db.BeginChanges()
	if err != nil {
		return err
	}
	a := &applier{ch: ch, ix: w.ix.Load(), volumes: map[uint64]int64{}, db: db}
	for _, p := range sorted {
		if err := a.path(p); err != nil {
			ch.Rollback()
			return err
		}
	}
	if err := ch.Commit(); err != nil {
		return err
	}
	reportImages(a.images)
	return nil
}
