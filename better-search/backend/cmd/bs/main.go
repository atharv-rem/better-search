// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The command line search (bs.exe): answers one search from the app's index
// and exits, for terminals, scripts and AI agents. It only reads the index;
// the app builds it and keeps it current.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"

	"better-search/backend/internal/database"
	"better-search/backend/internal/images"
	"better-search/backend/internal/indexer"
	"better-search/backend/internal/search"
	"better-search/backend/internal/winsearch"
)

// Set by build-backend.ps1.
var version = "dev"

// Exit codes, as grep's.
const (
	exitFound   = 0
	exitNothing = 1
	exitError   = 2
)

const usage = `Find files with Better Search's index, on every indexed drive.

Usage:
  bs <words>              find files and folders by name
  bs -c <words>           find files by the words inside them
  bs status               show the index's age, size and place

Examples:
  bs invoice 2024         names with both "invoice" and "2024"
  bs -c tax notes         documents that mention "tax" and "notes"
  bs kestrel -d -n 1      the best matching folder
  bs invoice --json       with sizes and dates, for scripts and agents

Options:
  -c, --content           search inside files, not their names
  -d, --dir               folders only
  -f, --file              files only
  -n, --limit <number>    the most results to show, 1 to 500 (default 20)
      --json              print JSON
  -h, --help              show this help
  -v, --version           show the version
      --                  what follows is all search words: bs -- status

Results are full paths, one per line, best match first. Text is UTF-8; the
JSON is plain ASCII, so it's safe with any console encoding.
Exit code: 0 found, 1 nothing found, 2 error.
`

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

func run(args []string, stdout, stderr io.Writer) int {
	fail := func(err error) int {
		fmt.Fprintln(stderr, "bs:", explain(err))
		return exitError
	}
	opts, err := parseArgs(args)
	if err != nil {
		fmt.Fprintf(stderr, "bs: %v\nRun \"bs --help\" for how to use it.\n", err)
		return exitError
	}

	switch opts.action {
	case actionHelp:
		fmt.Fprint(stdout, usage)
		return exitFound
	case actionVersion:
		fmt.Fprintln(stdout, "bs", version)
		return exitFound
	case actionAddToPath, actionRemoveFromPath:
		if err := updateUserPath(opts.action == actionAddToPath); err != nil {
			return fail(err)
		}
		return exitFound
	}

	settingsPath := filepath.Join(os.Getenv("APPDATA"), "better-search", "settings.json")
	settings := loadSettings(settingsPath)
	dbPath := database.DefaultPath()
	if settings.IndexFolder != "" {
		dbPath = filepath.Join(settings.IndexFolder, "index.db")
	}
	db, err := database.OpenExisting(dbPath)
	if err != nil {
		return fail(err)
	}
	defer db.Close()

	if opts.action == actionStatus {
		if err := printStatus(stdout, db, dbPath, opts.json); err != nil {
			return fail(err)
		}
		return exitFound
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	results, err := find(ctx, db, dbPath, settingsPath, settings, opts)
	if err != nil {
		return fail(err)
	}
	if opts.json {
		if err := printJSON(stdout, results); err != nil {
			return fail(err)
		}
	} else {
		for _, r := range results {
			fmt.Fprintln(stdout, r.Path)
		}
	}
	if !watcherRunning() {
		fmt.Fprintln(stderr, "bs: Better Search isn't running, so recent changes to files may be missing.")
	}
	if len(results) == 0 {
		fmt.Fprintln(stderr, "bs: nothing found.")
		return exitNothing
	}
	return exitFound
}

// appSettings is what bs needs of the app's settings.json (settings.rs).
type appSettings struct {
	IndexFolder string `json:"index_folder"` // empty: the default place
	Images      struct {
		Enabled bool `json:"enabled"`
	} `json:"images"`
}

// loadSettings reads settings.json. As in the app, a missing or unreadable
// one means the defaults.
func loadSettings(path string) appSettings {
	var s appSettings
	data, err := os.ReadFile(path)
	if err != nil || json.Unmarshal(data, &s) != nil {
		return appSettings{}
	}
	return s
}

func find(ctx context.Context, db *database.DB, dbPath, settingsPath string, settings appSettings, opts options) ([]search.Result, error) {
	ix := indexer.New(nil, indexer.DefaultExcludedDirs, indexer.DefaultExcludedPaths, nil)
	ix.Apply(indexer.LoadOptions(settingsPath))

	if opts.content {
		// With image indexing off, its text stays until deleted but isn't
		// searched.
		var pictures *images.Store
		if settings.Images.Enabled {
			pictures = images.New(images.Path(dbPath))
			defer pictures.Close()
		}
		return search.Content(ctx, db, winsearch.New(), pictures, opts.query, opts.limit, ix.Excluded)
	}

	// The index doesn't filter by kind: look through as many as it gives.
	limit := opts.limit
	if opts.kind != "" {
		limit = maxResults
	}
	results, err := search.Search(ctx, db, opts.query, limit, func(path string, isDir bool) bool {
		return opts.kind != "" && isDir != (opts.kind == kindDir) || ix.Excluded(path, isDir)
	})
	return results[:min(len(results), opts.limit)], err
}

// result is a search result as printed in JSON: only what means something
// outside the app.
type result struct {
	Path     string `json:"path"`
	Name     string `json:"name"`
	Type     string `json:"type"` // "file" or "directory"
	Size     int64  `json:"size"`
	Modified string `json:"modified,omitempty"` // RFC 3339, UTC
}

func printJSON(w io.Writer, results []search.Result) error {
	out := make([]result, 0, len(results))
	for _, r := range results {
		item := result{Path: r.Path, Name: r.Name, Type: r.Type, Size: r.Size}
		if item.Name == "" {
			item.Name = filepath.Base(r.Path) // not in the index yet
		}
		if r.ModifiedAt > 0 {
			item.Modified = time.Unix(r.ModifiedAt, 0).UTC().Format(time.RFC3339)
		}
		out = append(out, item)
	}
	return writeJSON(w, out)
}

// writeJSON writes v with everything beyond ASCII escaped: PowerShell reads
// a program's output in the console's old code page, which would garble it.
func writeJSON(w io.Writer, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	var b strings.Builder
	for _, r := range string(data) {
		if r < 0x80 {
			b.WriteRune(r)
			continue
		}
		for _, u := range utf16.Encode([]rune{r}) {
			fmt.Fprintf(&b, `\u%04x`, u)
		}
	}
	_, err = fmt.Fprintln(w, b.String())
	return err
}

func printStatus(w io.Writer, db *database.DB, dbPath string, asJSON bool) error {
	indexedAt, err := db.IndexedAt()
	if err != nil {
		return err
	}
	count, err := db.FileCount()
	if err != nil {
		return err
	}
	built, live := time.Unix(indexedAt, 0), watcherRunning()
	if asJSON {
		return writeJSON(w, map[string]any{
			"index":      dbPath,
			"files":      count,
			"last_built": built.UTC().Format(time.RFC3339),
			"updating":   live,
		})
	}
	updating := "yes"
	if !live {
		updating = "no, Better Search isn't running"
	}
	_, err = fmt.Fprintf(w, "Index:       %s\nFiles:       %d at the last full build\nLast built:  %s\nUpdating:    %s\n",
		dbPath, count, built.Format("2006-01-02 15:04"), updating)
	return err
}

// explain says what to do about the errors a user can fix.
func explain(err error) string {
	switch {
	case errors.Is(err, database.ErrNoIndex):
		return "there's no search index yet. Open Better Search and let it build one."
	case errors.Is(err, database.ErrOldIndex):
		return "the search index is from an older version. Open Better Search once to update it."
	case errors.Is(err, database.ErrNewIndex):
		return "the search index is from a newer Better Search than this bs. Update Better Search."
	case errors.Is(err, winsearch.ErrUnavailable):
		return "Windows Search is off, so files' contents can't be searched."
	case errors.Is(err, context.Canceled):
		return "stopped."
	}
	return err.Error()
}
