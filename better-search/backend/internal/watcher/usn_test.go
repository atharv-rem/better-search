// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package watcher

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

// TestJournalEditInPlace is the case the folder-time catch-up can't see: a
// file rewritten where it is, its folder's time unchanged. The journal has
// it, read without administrator rights.
func TestJournalEditInPlace(t *testing.T) {
	dir, err := filepath.Abs(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	drive := filepath.VolumeName(dir)
	j, err := openJournal(drive)
	if err != nil {
		t.Skipf("no change journal on %s: %v", drive, err)
	}
	defer j.Close()

	file := filepath.Join(dir, "notes.txt")
	os.WriteFile(file, []byte("first"), 0o644)
	dirInfo, _ := os.Stat(dir)

	if err := j.query(); err != nil {
		t.Fatal(err)
	}
	start := j.next

	// Edit in place.
	f, err := os.OpenFile(file, os.O_WRONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	f.WriteString("second, longer")
	f.Close()
	if after, _ := os.Stat(dir); !after.ModTime().Equal(dirInfo.ModTime()) {
		t.Log("the folder's time changed too (not expected on NTFS)")
	}
	time.Sleep(50 * time.Millisecond)

	if err := j.query(); err != nil {
		t.Fatal(err)
	}
	_, wantRec, err := fileID(file)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	err = j.read(start, j.next, func(c change) error {
		if uint32(c.ref&refMask) == wantRec {
			found = true
		}
		return nil
	})
	if err != nil {
		t.Fatalf("read the journal: %v", err)
	}
	if !found {
		t.Fatal("the edit isn't in the journal")
	}

	// The reference leads back to the file's path.
	root, _ := windows.UTF16PtrFromString(drive + `\`)
	hint, err := windows.CreateFile(root, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(hint)
	var ref uint64
	j.read(start, j.next, func(c change) error {
		if uint32(c.ref&refMask) == wantRec {
			ref = c.ref
		}
		return nil
	})
	if p, ok := pathOf(hint, ref); !ok || !strings.EqualFold(p, file) {
		t.Fatalf("path of the reference: %q, %v; want %s", p, ok, file)
	}

	// A bookmark from before the journal's start is reported, not skipped.
	if j.low > 0 {
		if err := j.read(j.low-1, j.next, func(change) error { return nil }); err != errBehind {
			t.Fatalf("reading from before the journal: %v, want errBehind", err)
		}
	}
}
