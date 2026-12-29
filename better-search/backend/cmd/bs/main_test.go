// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows/registry"

	"better-search/backend/internal/database"
)

func TestParseArgs(t *testing.T) {
	search := func(change func(*options)) options {
		o := options{query: "tax notes", limit: defaultResults}
		change(&o)
		return o
	}
	for _, c := range []struct {
		args string
		want options
	}{
		{"tax notes", search(func(o *options) {})},
		{"tax --dir notes -n 3", search(func(o *options) { o.kind, o.limit = kindDir, 3 })},
		{"--json --limit=7 -c tax notes", search(func(o *options) { o.json, o.limit, o.content = true, 7, true })},
		{"status --json", options{action: actionStatus, query: "status", limit: defaultResults, json: true}},
		{"-- status", options{query: "status", limit: defaultResults}},
		{"-- -n", options{query: "-n", limit: defaultResults}},
		{"", options{action: actionHelp, limit: defaultResults}},
	} {
		got, err := parseArgs(strings.Fields(c.args))
		if err != nil || got != c.want {
			t.Errorf("parseArgs(%q) = %+v, %v; want %+v", c.args, got, err, c.want)
		}
	}
	for _, bad := range []string{"-n", "x -n 0", "x -n 501", "x -n many", "x --what", "x --json=1", "--json", "x -d -f", "x -c -d"} {
		if got, err := parseArgs(strings.Fields(bad)); err == nil {
			t.Errorf("parseArgs(%q) = %+v, want an error", bad, got)
		}
	}
}

func TestPathEntries(t *testing.T) {
	const dir = `C:\Apps\Better Search`
	// Longer than NSIS can hold, with odd entries that must survive.
	long := `%USERPROFILE%\bin;;"C:\A B";` + strings.Repeat(`C:\some\folder;`, 200)
	for _, path := range []string{"", `C:\bin`, `C:\bin;`, long} {
		added := withDir(path, dir)
		if !strings.HasPrefix(added, path) || !strings.HasSuffix(added, dir) {
			t.Errorf("withDir changed the existing entries of %.60q", path)
		}
		if again := withDir(added, dir); again != added {
			t.Errorf("added twice to %.60q", path)
		}
		if got := strings.TrimSuffix(withoutDir(added, dir), ";"); got != strings.TrimSuffix(path, ";") {
			t.Errorf("withoutDir(%.60q) = %.60q", added, got)
		}
	}
	t.Setenv("BS_TEST_APPS", `C:\Apps`)
	for _, same := range []string{`c:\apps\better search\`, `"C:\Apps\Better Search"`, `%BS_TEST_APPS%\Better Search`} {
		if withDir(same, dir) != same {
			t.Errorf("%q isn't seen as the same folder", same)
		}
	}
	if got := withoutDir(`C:\Apps\Better Search 2;C:\Apps`, dir); got != `C:\Apps\Better Search 2;C:\Apps` {
		t.Errorf("removed another folder: %q", got)
	}
}

// The registry side, in a key of the test's own rather than the real PATH.
func TestUpdatePathIn(t *testing.T) {
	const keyPath, dir = `Software\better-search-bs-test`, `C:\Apps\Better Search`
	key, _, err := registry.CreateKey(registry.CURRENT_USER, keyPath, registry.ALL_ACCESS)
	if err != nil {
		t.Fatal(err)
	}
	defer registry.DeleteKey(registry.CURRENT_USER, keyPath)
	defer key.Close()

	long := strings.TrimSuffix(strings.Repeat(`%USERPROFILE%\bin;`, 300), ";")
	for _, kind := range []uint32{registry.EXPAND_SZ, registry.SZ} {
		set := key.SetExpandStringValue
		if kind == registry.SZ {
			set = key.SetStringValue
		}
		if err := set("Path", long); err != nil {
			t.Fatal(err)
		}
		for _, step := range []struct {
			add, changes bool
			want         string
		}{{true, true, long + ";" + dir}, {true, false, long + ";" + dir}, {false, true, long}, {false, false, long}} {
			changed, err := updatePathIn(keyPath, dir, step.add)
			got, gotKind, _ := key.GetStringValue("Path")
			if err != nil || changed != step.changes || got != step.want || gotKind != kind {
				t.Errorf("add=%v: changed=%v, type %d, %d characters, %v", step.add, changed, gotKind, len(got), err)
			}
		}
	}

	key.DeleteValue("Path")
	if _, err := updatePathIn(keyPath, dir, true); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := key.GetStringValue("Path"); got != dir {
		t.Errorf("with no PATH before: %q", got)
	}
}

// A search from end to end, in an index that settings.json says was moved.
func TestRun(t *testing.T) {
	home, moved := t.TempDir(), t.TempDir()
	t.Setenv("APPDATA", home)
	t.Setenv("LOCALAPPDATA", filepath.Join(home, "local"))

	var stdout, stderr bytes.Buffer
	bs := func(args ...string) int {
		stdout.Reset()
		stderr.Reset()
		return run(args, &stdout, &stderr)
	}
	if code := bs("kestrel"); code != exitError || !strings.Contains(stderr.String(), "no search index yet") {
		t.Fatalf("without an index: exit %d, %s", code, &stderr)
	}
	if _, err := os.Stat(filepath.Join(home, "local")); err == nil {
		t.Fatal("bs created the index's folder")
	}

	settings, _ := json.Marshal(map[string]any{
		"index_folder": moved,
		"indexing":     map[string]any{"excluded_folders": []string{`C:\hidden`}},
	})
	if err := os.MkdirAll(filepath.Join(home, "better-search"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "better-search", "settings.json"), settings, 0o644); err != nil {
		t.Fatal(err)
	}
	db, err := database.Open(filepath.Join(moved, "index.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	if code := bs("kestrel"); code != exitError || !strings.Contains(stderr.String(), "no search index yet") {
		t.Fatalf("with an empty index: exit %d, %s", code, &stderr)
	}
	bulk, err := db.BeginBulk()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range []database.File{
		{ID: 1, Name: `C:`, IsDir: true},
		{ID: 2, ParentID: 1, Name: "kestrel", IsDir: true},
		{ID: 3, ParentID: 2, Name: "kestrel é😀.txt", Size: 5, ModifiedAt: 1},
		{ID: 4, ParentID: 1, Name: "hidden", IsDir: true},
		{ID: 5, ParentID: 4, Name: "kestrel secret.txt"},
	} {
		if err := bulk.Add(f); err != nil {
			t.Fatal(err)
		}
	}
	if err := bulk.Commit(); err != nil {
		t.Fatal(err)
	}

	const folder, file = `C:\kestrel`, `C:\kestrel\kestrel é😀.txt`
	for _, c := range []struct{ args, want string }{
		{"kestrel", folder + "\n" + file + "\n"},
		{"kestrel -n 1", folder + "\n"},
		{"kestrel -d", folder + "\n"},
		{"kestrel -f -n 1", file + "\n"},
	} {
		if code := bs(strings.Fields(c.args)...); code != exitFound || stdout.String() != c.want {
			t.Errorf("bs %s: exit %d, printed %q (%s); want %q", c.args, code, &stdout, &stderr, c.want)
		}
	}

	if code := bs("nowhere", "--json"); code != exitNothing || strings.TrimSpace(stdout.String()) != "[]" {
		t.Errorf("nothing found: exit %d, printed %q", code, &stdout)
	}
	bs("kestrel", "-f", "--json")
	for _, b := range stdout.Bytes() {
		if b >= 0x80 {
			t.Fatal("the JSON isn't plain ASCII")
		}
	}
	var got []result
	want := result{Path: file, Name: "kestrel é😀.txt", Type: "file", Size: 5, Modified: "1970-01-01T00:00:01Z"}
	if err := json.Unmarshal(stdout.Bytes(), &got); err != nil || len(got) != 1 || got[0] != want {
		t.Errorf("JSON = %+v, %v; want %+v", got, err, want)
	}
	if code := bs("status"); code != exitFound || !strings.Contains(stdout.String(), moved) {
		t.Errorf("status: exit %d, printed %q (%s)", code, &stdout, &stderr)
	}
}
