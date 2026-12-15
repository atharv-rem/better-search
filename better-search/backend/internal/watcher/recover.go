// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package watcher

// Finding what changed while events weren't coming in: since the app last
// ran, or while Windows dropped them (too many at once). The change journal
// (usn.go) says exactly, from the drive's bookmark; when it can't, the
// folder scan (catchup.go) is the fallback.
//
// The bookmark moves forward only while no events are missing: a drive that
// lost events is "blocked" until a recovery has read the journal past them.
// So whatever was missed, the next recovery, in this run or the next, reads
// it from the journal.

import (
	"context"
	"errors"
	"log"
	"sync"
	"time"

	"better-search/backend/internal/database"
)

var (
	errNoBookmark = errors.New("no bookmark for the drive yet")
	errTooMany    = errors.New("too many changes to go through one by one")
)

// mark is a bookmark to save: a journal and a USN in it.
type mark struct {
	journal uint64
	usn     int64
}

// driveState is what the watcher keeps per watched drive.
type driveState struct {
	serial uint64
	// The drive's journal, for where it stands now (sample); nil if the
	// drive has none. jmu guards it.
	j   *journal
	jmu sync.Mutex

	// Under watcher.mu:
	lost    int  // times events were lost on the drive
	blocked bool // events may be missing that no recovery has found yet
	// The journal's position at the start of the last batch: everything
	// before it has had its event delivered by the next batch's end.
	last mark
}

// track starts keeping state for a drive about to be watched. It's blocked
// until its first recovery, which finds what changed while the app was
// closed.
func (w *watcher) track(drive string) *driveState {
	serial, _, _ := fileID(drive + `\`)
	ds := &driveState{serial: serial, blocked: true}
	if j, err := openJournal(drive); err == nil {
		ds.j = j
	} else {
		log.Printf("WARN: Drive %s has no change journal Better Search can read, so changes made while it wasn't running "+
			"will be found by checking every folder instead (slower). Details: %v", drive, err)
	}
	w.mu.Lock()
	w.drives[drive] = ds
	w.mu.Unlock()
	return ds
}

// sample is where the drive's journal stands now, or false.
func (ds *driveState) sample() (mark, bool) {
	if ds.j == nil {
		return mark{}, false
	}
	ds.jmu.Lock()
	defer ds.jmu.Unlock()
	if err := ds.j.query(); err != nil {
		return mark{}, false
	}
	return mark{ds.j.id, ds.j.next}, true
}

// lostOn records that events were lost on drive. Must be called with mu held.
func (w *watcher) lostOn(drive string) {
	w.missed[drive] = true
	if ds := w.drives[drive]; ds != nil {
		ds.lost++
		ds.blocked = true
	}
}

// recover finds what changed on drive while events weren't coming in. One at
// a time per drive: a second waits for the first, then reads what's left.
// afterLoss is false for the check at start.
func (w *watcher) recover(drive string, afterLoss bool) {
	m, _ := w.catching.LoadOrStore(drive, &sync.Mutex{})
	m.(*sync.Mutex).Lock()
	defer m.(*sync.Mutex).Unlock()

	w.mu.Lock()
	ds := w.drives[drive]
	var lostBefore int
	if ds != nil {
		lostBefore = ds.lost
	}
	w.mu.Unlock()
	if ds == nil {
		return
	}

	start := time.Now()
	gap := afterLoss // the folder scan may then miss something: the index is stale
	if ds.j != nil {
		to, records, paths, err := w.readJournal(drive, ds)
		if err == nil {
			log.Printf("Caught up on drive %s from its change journal: %d changes %s, %d files and folders to update in the index (took %v).",
				drive, records, since(afterLoss), len(paths), time.Since(start).Round(time.Millisecond))
			w.queue(drive, paths, to, lostBefore)
			return
		}
		if errors.Is(err, errNoBookmark) {
			log.Printf("Drive %s: the watcher hasn't saved its place in the change journal yet (normal the first time), "+
				"so checking every folder for changes %s instead.", drive, since(afterLoss))
		} else {
			log.Printf("WARN: Couldn't read drive %s's change journal, so checking every folder for changes %s instead (slower). Details: %v",
				drive, since(afterLoss), err)
			gap = gap || errors.Is(err, errBehind)
		}
	} else {
		log.Printf("Checking every folder on drive %s for changes %s.", drive, since(afterLoss))
	}

	// Where the journal stands before the scan: from here on, it has it all.
	to, _ := ds.sample()
	err := w.scanFolders(drive)
	switch {
	case errors.Is(err, errStopCatchUp):
		log.Printf("Stopped checking drive %s for missed changes: the index is being rebuilt, which picks them up anyway.", drive)
		return // the full index brings everything in; stays blocked until a recovery runs
	case err != nil:
		log.Printf("WARN: Couldn't finish checking drive %s for missed changes, so some recent changes there may not show "+
			"in search until the index is rebuilt (Settings > Indexing > Rebuild index). Details: %v", drive, err)
		return
	}
	if gap {
		log.Printf("WARN: Some changes on drive %s may have been missed (Windows reported too many at once, or cleared its "+
			"change journal first), so the index is marked as possibly out of date. Rebuilding it (Settings > Indexing > "+
			"Rebuild index) makes it fully current.", drive)
		db, err := database.Open(w.dbPath)
		if err == nil {
			err = db.MarkStale()
			db.Close()
		}
		if err != nil {
			log.Printf("WARN: Couldn't mark the index as possibly out of date. Details: %v", err)
		}
	}
	w.queue(drive, nil, to, lostBefore)
}

// since says, for the log, which changes a recovery is after.
func since(afterLoss bool) string {
	if afterLoss {
		return "missed while it was busy"
	}
	return "made while Better Search wasn't running"
}

// readJournal lists the paths changed on the drive since its bookmark: for
// each file the journal names, where the index has it (it may be gone, or
// moved) and where it is now. It reads up to where the journal stood when it
// started, returned as the new bookmark.
func (w *watcher) readJournal(drive string, ds *driveState) (to mark, records int, paths []string, err error) {
	db, err := database.Open(w.dbPath)
	if err != nil {
		return mark{}, 0, nil, err
	}
	defer db.Close()
	jid, from, ok, err := db.Bookmark(ds.serial)
	if err != nil {
		return mark{}, 0, nil, err
	}
	if !ok {
		return mark{}, 0, nil, errNoBookmark
	}
	vol, ok, err := db.LookupVolume(ds.serial)
	if err != nil || !ok {
		return mark{}, 0, nil, errors.New("the drive isn't in the index")
	}

	// A journal of its own: reading takes a while, and sample() mustn't wait.
	j, err := openJournal(drive)
	if err != nil {
		return mark{}, 0, nil, err
	}
	defer j.Close()
	if j.id != jid {
		return mark{}, 0, nil, errBehind // made again since: what was in the old one is gone
	}
	to = mark{j.id, j.next}

	refs := map[uint64]struct{}{}
	err = j.read(from, to.usn, func(c change) error {
		records++
		refs[c.ref] = struct{}{}
		if len(refs) > maxDirty {
			return errTooMany
		}
		return nil
	})
	if err != nil {
		return mark{}, 0, nil, err
	}

	ids := make([]int64, 0, len(refs))
	for ref := range refs {
		ids = append(ids, vol<<32|int64(uint32(ref&refMask)))
	}
	was, err := db.PathsByID(context.Background(), ids)
	if err != nil {
		return mark{}, 0, nil, err
	}
	for _, p := range was {
		paths = append(paths, p)
	}
	for ref := range refs {
		if p, ok := pathOf(j.h, ref); ok {
			paths = append(paths, p)
		}
	}
	return to, records, paths, nil
}

// queue marks what a recovery found as dirty, for the next batch, and the
// bookmark to save once that batch is in: everything before it was found.
// If events were lost on the drive meanwhile, some may be from after it, so
// the drive stays blocked until the recovery those losses scheduled.
func (w *watcher) queue(drive string, paths []string, to mark, lostBefore int) {
	w.mu.Lock()
	defer w.mu.Unlock()
	for _, p := range paths {
		if w.wanted(p) {
			w.addLocked(p)
		}
	}
	if to.usn != 0 {
		w.marks[drive] = to
	}
	if ds := w.drives[drive]; ds != nil && ds.lost == lostBefore {
		ds.blocked = false
	}
	w.schedule(settleTime)
}

// advance saves bookmarks after a batch is in the index: those recoveries
// asked for, and for each drive that hasn't lost events, where its journal
// stood at the start of the batch before (now holds where it stands at this
// one's). Called with procMu held.
func (w *watcher) advance(db *database.DB, now, asked map[string]mark) {
	type save struct {
		serial uint64
		m      mark
	}
	var saves []save
	w.mu.Lock()
	for d, ds := range w.drives {
		m, ok := asked[d]
		switch {
		case ok:
		case ds.blocked:
			ds.last = mark{}
			continue
		default:
			m = ds.last
		}
		ds.last = now[d]
		if m.usn != 0 {
			saves = append(saves, save{ds.serial, m})
		}
	}
	w.mu.Unlock()
	for _, s := range saves {
		if err := db.SetBookmark(s.serial, s.m.journal, s.m.usn); err != nil {
			log.Printf("WARN: Couldn't save the watcher's place in a drive's change journal, so the next time Better Search "+
				"starts it may check every folder for missed changes instead (slower). Details: %v", err)
		}
	}
}
