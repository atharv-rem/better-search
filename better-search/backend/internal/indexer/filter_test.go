// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package indexer

import "testing"

// The shortcuts Windows and Office keep to recently opened files point at
// files that are indexed themselves, so they would only list them twice.
func TestExcludedRecentShortcuts(t *testing.T) {
	ix := New(nil, DefaultExcludedDirs, DefaultExcludedPaths, nil)
	for path, want := range map[string]bool{
		`C:\Users\me\AppData\Roaming\Microsoft\Windows\Recent\report.docx.lnk`:       true,
		`C:\Users\me\AppData\Roaming\Microsoft\Office\Recent\report (2).LNK`:         true,
		`C:\Users\me\AppData\Roaming\Microsoft\Office\Recent\index.dat`:              true,
		`C:\Users\me\AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Word.lnk`: false,
		`C:\Users\me\Documents\Office\Recent\report.docx`:                            false, // only the one under Roaming\Microsoft
	} {
		if got := ix.Excluded(path, false); got != want {
			t.Errorf("Excluded(%s) = %v, want %v", path, got, want)
		}
	}
}

// The app's own data and Phone Link's view of a phone stay out of the index,
// the files the watcher and the results check one at a time included.
func TestExcludedOwnDataAndPhones(t *testing.T) {
	ix := New(nil, DefaultExcludedDirs, DefaultExcludedPaths, nil)
	for path, want := range map[string]bool{
		`C:\Users\me\AppData\Local\better-search\index.db`:              true,
		`D:\better-search-data\index.db`:                                true,
		`C:\Users\me\CrossDevice\Pixel 8\storage\Download\Me.pdf`:       true,
		`C:\Users\me\Documents\CrossDevice\notes.txt`:                   false, // only the one Phone Link makes
		`C:\Users\me\Documents\better-search\notes.txt`:                 false,
		`C:\Users\me\Downloads\better-search\better-search\src\App.tsx`: false,
	} {
		if got := ix.Excluded(path, false); got != want {
			t.Errorf("Excluded(%s) = %v, want %v", path, got, want)
		}
	}
}
