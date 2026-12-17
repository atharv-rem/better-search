// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package watcher

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"better-search/backend/internal/database"
	"better-search/backend/internal/indexer"
)

// sizeIn is the size the index has for path, or -1 when it doesn't have it.
func sizeIn(t *testing.T, db *database.DB, path string) int64 {
	t.Helper()
	ch, err := db.BeginChanges()
	if err != nil {
		t.Fatal(err)
	}
	dir, ok, err := ch.FindByPath(filepath.Dir(path))
	ch.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	if !ok {
		return -1
	}
	kids, err := db.Children(dir)
	if err != nil {
		t.Fatal(err)
	}
	k, ok := kids[filepath.Base(path)]
	if !ok {
		return -1
	}
	return k.Size
}

// newTestWatcher is a watcher on the index at dbPath, tracking dir's drive,
// with no events coming in: only what recover finds.
func newTestWatcher(t *testing.T, dbPath, dir string) (*watcher, *driveState) {
	t.Helper()
	w := &watcher{
		dbPath: dbPath,
		ownDir: strings.ToLower(filepath.Dir(dbPath)),
		dirty:  map[string]struct{}{},
		missed: map[string]bool{},
		marks:  map[string]mark{},
		drives: map[string]*driveState{},
	}
	w.ix.Store(indexer.New(nil, nil, nil, nil))
	ds := w.track(filepath.VolumeName(dir))
	if ds.j == nil {
		t.Skip("no change journal")
	}
	t.Cleanup(func() {
		ds.j.Close()
		w.procMu.Lock()
		w.closeDB()
		w.procMu.Unlock()
	})
	return w, ds
}

// TestRecoverFromJournal: changes made while no events came in (the app was
// closed, or Windows dropped them) are found in the change journal, the edit
// in place the folder scan can't see included, and the bookmark moves on.
func TestRecoverFromJournal(t *testing.T) {
	dir, err := filepath.Abs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(t.TempDir(), "index.db")
	db, err := database.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	seed(t, db, dir)
	ix := indexer.New(nil, nil, nil, nil)

	edited := filepath.Join(dir, "report.txt")
	gone := filepath.Join(dir, "old.txt")
	renamed := filepath.Join(dir, "draft.txt")
	os.WriteFile(edited, []byte("first"), 0o644)
	os.WriteFile(gone, []byte("bye"), 0o644)
	os.WriteFile(renamed, []byte("draft"), 0o644)
	apply(t, db, ix, edited, gone, renamed)

	w, ds := newTestWatcher(t, dbPath, dir)
	start, _ := ds.sample()
	if err := db.SetBookmark(ds.serial, start.journal, start.usn); err != nil {
		t.Fatal(err)
	}

	// Unseen changes.
	f, err := os.OpenFile(edited, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString("second, and longer")
	f.Close()
	os.Remove(gone)
	final := filepath.Join(dir, "final.txt")
	os.Rename(renamed, final)
	shot := filepath.Join(dir, "album", "board.png")
	os.MkdirAll(filepath.Dir(shot), 0o755)
	os.WriteFile(shot, []byte("png"), 0o644)

	w.recover(filepath.VolumeName(dir), true)
	w.flush()

	if got := sizeIn(t, db, edited); got != int64(len("second, and longer")) {
		t.Errorf("edited in place: size %d in the index", got)
	}
	if sizeIn(t, db, gone) != -1 {
		t.Error("deleted file still in the index")
	}
	if sizeIn(t, db, renamed) != -1 || sizeIn(t, db, final) == -1 {
		t.Error("rename not followed")
	}
	if sizeIn(t, db, shot) == -1 {
		t.Error("image in a new folder not added")
	}
	if db.Stale() {
		t.Error("marked stale, though the journal had everything")
	}
	_, usn, ok, _ := db.Bookmark(ds.serial)
	if !ok || usn <= start.usn {
		t.Errorf("bookmark didn't move on: %d, was %d", usn, start.usn)
	}
	w.mu.Lock()
	blocked := ds.blocked
	w.mu.Unlock()
	if blocked {
		t.Error("drive still blocked after a recovery")
	}
}

// TestRecoverFallsBack: a bookmark the journal no longer reaches back to
// means the folder scan, and a stale index, as a change may have been missed.
func TestRecoverFallsBack(t *testing.T) {
	dir, err := filepath.Abs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	dbPath := filepath.Join(t.TempDir(), "index.db")
	db, err := database.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	seed(t, db, dir)
	// The folders above dir as the index would have them, times included, so
	// the scan only goes into dir (and not the whole drive).
	ch, err := db.BeginChanges()
	if err != nil {
		t.Fatal(err)
	}
	for p := filepath.Dir(dir); ; p = filepath.Dir(p) {
		id, ok, err := ch.FindByPath(p)
		info, serr := os.Stat(p)
		if err != nil || !ok || serr != nil {
			t.Fatalf("%s: %v %v %v", p, ok, err, serr)
		}
		if err := ch.SetMtime(id, info.ModTime().Unix()); err != nil {
			t.Fatal(err)
		}
		if filepath.Dir(p) == p {
			break
		}
	}
	if err := ch.Commit(); err != nil {
		t.Fatal(err)
	}

	w, ds := newTestWatcher(t, dbPath, dir)
	if ds.j.low == 0 {
		t.Skip("the journal hasn't wrapped yet: no bookmark can be behind it")
	}
	if err := db.SetBookmark(ds.serial, ds.j.id, ds.j.low-1); err != nil {
		t.Fatal(err)
	}
	added := filepath.Join(dir, "new.txt")
	os.WriteFile(added, []byte("x"), 0o644)

	w.recover(filepath.VolumeName(dir), true)
	w.flush()

	if sizeIn(t, db, added) == -1 {
		t.Error("the folder scan didn't add the new file")
	}
	if !db.Stale() {
		t.Error("not marked stale after falling back")
	}
	if _, usn, _, _ := db.Bookmark(ds.serial); usn < ds.j.low {
		t.Error("bookmark not moved past the gap")
	}
}
