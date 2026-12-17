// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"runtime/debug"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"better-search/backend/internal/clipboard"
	"better-search/backend/internal/database"
	"better-search/backend/internal/images"
	"better-search/backend/internal/indexer"
	"better-search/backend/internal/ipc"
	"better-search/backend/internal/memory"
	"better-search/backend/internal/search"
	"better-search/backend/internal/winsearch"
)

// The search helper (better-search-helper.exe): answers the app's searches
// over stdin/stdout and starts full indexes. The file watcher and the indexer
// are separate programs built from cmd/watcher and cmd/indexer, so each
// shows under its own name in Task Manager.
func main() {
	dbPath := flag.String("db", database.DefaultPath(), "path to the SQLite index")
	settingsPath := flag.String("settings", "", "the app's settings.json, for the user's indexing exclusions")
	flag.Parse()
	// The app timestamps each line, and reads a leading "ERROR: " or "WARN: "
	// as its level.
	log.SetFlags(0)

	// Runs for as long as the app, idle most of the time: collect garbage
	// sooner, so the heap stays small between searches.
	debug.SetGCPercent(50)

	log.Println("Search backend started.")

	db, err := database.Open(*dbPath)
	if err != nil {
		log.Fatalf("ERROR: Couldn't open the search index at %s, so the search backend can't start and searches "+
			"won't return files. Details: %v", *dbPath, err)
	}
	defer db.Close()
	log.Printf("Using the search index at %s.", *dbPath)

	out := ipc.NewWriter(os.Stdout)

	// Handle graceful shutdown signals (Ctrl+C / SIGTERM)
	sigChan := make(chan os.Signal, 1)
	signal.Notify(sigChan, os.Interrupt, syscall.SIGTERM)

	go func() {
		<-sigChan
		log.Println("Search backend asked to stop; closing the index and exiting.")
		db.Close()
		os.Exit(0)
	}()

	var indexing atomic.Bool
	excluded := &exclusions{settingsPath: *settingsPath}

	// Typing sends a search per pause, and only the newest one's results are
	// shown: each new search cancels the one before, which stops mid-query
	// rather than queueing the new one behind it. Called from the request loop
	// only, so cancelSearch needs no lock.
	// A content search replaces a name search too: the box shows one or the
	// other.
	cancelSearch := context.CancelFunc(func() {})
	contents := winsearch.New()
	// Text the shell read in images with Windows' OCR (images.go).
	pictures := images.New(images.Path(*dbPath))
	// What the user copied, encrypted (clipboard.go).
	clips := clipboard.New(clipboard.Path(*dbPath))
	startSearch := func(req ipc.Request) {
		cancelSearch()
		ctx, cancel := context.WithCancel(context.Background())
		cancelSearch = cancel
		go func() {
			defer cancel()
			var results []search.Result
			var err error
			if req.Type == ipc.TypeContent {
				// With image indexing off, its text stays until deleted but
				// isn't searched.
				var imgs *images.Store
				if req.WithImages {
					imgs = pictures
				}
				results, err = search.Content(ctx, db, contents, imgs, req.Query, req.Limit, excluded.skip)
			} else {
				results, err = search.Search(ctx, db, req.Query, req.Limit, excluded.skip)
			}
			switch {
			case ctx.Err() != nil:
				out.ErrorCode(req.ID, req.Type, ipc.CodeSuperseded, "a newer search replaced this one")
			case errors.Is(err, winsearch.ErrUnavailable):
				out.ErrorCode(req.ID, req.Type, ipc.CodeNoWinSearch, err.Error())
			case err != nil:
				out.Error(req.ID, req.Type, err.Error())
			default:
				out.OK(req.ID, req.Type, results, nil)
			}
		}()
	}

	log.Println("Search backend ready for searches.")

	// Read input from Stdin (sent by Tauri IPC)
	lines := newLineReader(os.Stdin, maxRequestBytes)

	for {
		raw, err := lines.next()
		if errors.Is(err, errLineTooLong) {
			// Its id is in the skipped line, so the request waits until it's
			// given up; the backend reads on.
			log.Printf("WARN: Skipped a request longer than %d MiB from the app. Details: %v", maxRequestBytes>>20, err)
			out.Error("", "", err.Error())
			continue
		}
		if err != nil {
			if !errors.Is(err, io.EOF) {
				log.Printf("WARN: Lost the connection to the app, so the search backend is stopping. Details: %v", err)
			}
			break
		}
		line := string(raw)
		if strings.TrimSpace(line) == "" {
			continue
		}

		var req ipc.Request
		if err := json.Unmarshal([]byte(line), &req); err != nil {
			out.Error("", "", fmt.Sprintf("Failed to parse request: %v", err))
			continue
		}
		if req.Type == "" {
			req.Type = ipc.TypeSearch
		}

		switch req.Type {
		case ipc.TypeSearch, ipc.TypeContent:
			startSearch(req)

		case ipc.TypeOpen:
			// The indexer holds the write lock and replaces usage stats with its
			// start-of-scan snapshot anyway, so this open can't be recorded.
			if indexing.Load() {
				out.OK(req.ID, req.Type, nil, nil)
				continue
			}
			if err := db.MarkOpened(req.FileID); err != nil {
				out.Error(req.ID, req.Type, err.Error())
				continue
			}
			out.OK(req.ID, req.Type, nil, nil)

		// Off the request loop: a watcher batch may hold the write lock for a
		// moment, and searches keep coming meanwhile.
		case ipc.TypeRenamed, ipc.TypeDeleted:
			// As for opens: the indexer holds the write lock, and its scan
			// picks up what's on disk anyway (or the watcher does after it).
			if indexing.Load() || req.FileID == 0 {
				out.OK(req.ID, req.Type, nil, nil)
				continue
			}
			go func(req ipc.Request) {
				var err error
				if req.Type == ipc.TypeRenamed {
					err = db.Renamed(req.FileID, req.Name)
				} else {
					err = db.Deleted(req.FileID)
				}
				if err != nil {
					// The watcher still catches it, a couple of seconds later.
					log.Printf("WARN: Couldn't update the search index after a %s; it will catch up from the "+
						"file watcher shortly. Details: %v", req.Type, err)
					out.Error(req.ID, req.Type, err.Error())
					return
				}
				out.OK(req.ID, req.Type, nil, nil)
			}(req)

		case ipc.TypeStatus:
			indexedAt, _ := db.IndexedAt()
			count, _ := db.FileCount()
			cacheUsed, err := db.CacheUsed(context.Background())
			if err != nil {
				log.Printf("WARN: Couldn't measure how much memory the search index's cache uses; the figure in Settings "+
					"may be missing. Details: %v", err)
			}
			out.OK(req.ID, req.Type, nil, ipc.Status{
				Indexing:   indexing.Load(),
				IndexedAt:  indexedAt,
				FileCount:  count,
				CacheBytes: cacheUsed,
				CacheLimit: database.CacheLimit,
			})

		case ipc.TypeExclusions:
			out.OK(req.ID, req.Type, nil, map[string]any{
				"names": indexer.DefaultExcludedDirs,
				"paths": indexer.DefaultExcludedPaths,
			})

		case ipc.TypeTrim:
			contents.Release()
			pictures.Close()
			// Drops the decrypted clips and their in-memory index too.
			clips.Close()
			db.Trim()
			memory.Trim()

		// Off the request loop: one pass over every file takes a few seconds.
		case ipc.TypeStorage:
			if indexing.Load() {
				out.ErrorCode(req.ID, req.Type, ipc.CodeBusy, "indexing is running")
				continue
			}
			go func(req ipc.Request) {
				kinds, err := db.Storage(context.Background())
				if err != nil {
					out.Error(req.ID, req.Type, err.Error())
					return
				}
				out.OK(req.ID, req.Type, nil, map[string]any{"kinds": kinds})
			}(req)

		// Off the request loop: walking the folders takes a moment, and
		// searches keep coming meanwhile.
		case ipc.TypeImagesScan:
			go func(req ipc.Request) {
				pending, err := pictures.Pending(context.Background(), req.Folders, excluded.skip)
				if err != nil {
					out.Error(req.ID, req.Type, err.Error())
					return
				}
				if pending == nil {
					pending = []images.Image{}
				}
				out.OK(req.ID, req.Type, nil, map[string]any{"pending": pending})
			}(req)

		case ipc.TypeImagesCheck:
			go func(req ipc.Request) {
				pending, err := pictures.Check(context.Background(), req.Folders, req.Paths, excluded.skip)
				if err != nil {
					out.Error(req.ID, req.Type, err.Error())
					return
				}
				if pending == nil {
					pending = []images.Image{}
				}
				out.OK(req.ID, req.Type, nil, map[string]any{"pending": pending})
			}(req)

		case ipc.TypeImagesAdd:
			go func(req ipc.Request) {
				if err := pictures.Add(context.Background(), req.Images); err != nil {
					out.Error(req.ID, req.Type, err.Error())
					return
				}
				out.OK(req.ID, req.Type, nil, nil)
			}(req)

		case ipc.TypeImagesStatus:
			st, err := pictures.Stats(context.Background())
			if err != nil {
				out.Error(req.ID, req.Type, err.Error())
				continue
			}
			out.OK(req.ID, req.Type, nil, st)

		case ipc.TypeImagesDelete:
			if err := pictures.Delete(); err != nil {
				out.Error(req.ID, req.Type, err.Error())
				continue
			}
			out.OK(req.ID, req.Type, nil, nil)

		// Off the request loop: the first search decrypts every clip.
		case ipc.TypeClipAdd, ipc.TypeClipSearch, ipc.TypeClipGet, ipc.TypeClipPin, ipc.TypeClipKeywords,
			ipc.TypeClipDelete, ipc.TypeClipClear, ipc.TypeClipWipe, ipc.TypeClipStatus:
			go handleClip(out, clips, req)

		case ipc.TypeReindex:
			if !indexing.CompareAndSwap(false, true) {
				out.ErrorCode(req.ID, req.Type, ipc.CodeBusy, "indexing is already running")
				continue
			}
			// Start blocks until the user answers the UAC prompt, so keep
			// reading requests meanwhile.
			go func(id string) {
				defer indexing.Store(false)
				// Before the UAC prompt: a full disk would only fail minutes in.
				err := indexer.CheckSpace(*dbPath)
				var session *indexer.Session
				if err == nil {
					session, err = indexer.Start(*dbPath)
				}
				if err != nil {
					code := ""
					switch {
					case errors.Is(err, indexer.ErrAdminDenied):
						code = ipc.CodeAdminDenied
					case errors.Is(err, indexer.ErrBusy):
						code = ipc.CodeBusy
					case errors.Is(err, indexer.ErrDiskFull):
						code = ipc.CodeDiskFull
					}
					out.ErrorCode(id, ipc.TypeReindex, code, err.Error())
					return
				}
				out.OK(id, ipc.TypeReindex, nil, nil)
				stats, err := session.Serve(db, indexer.LoadOptions(*settingsPath), func(p indexer.Progress) {
					out.OK("", ipc.EventIndexProgress, nil, p)
				})
				if err != nil {
					log.Printf("ERROR: Rebuilding the search index failed. Details: %v", err)
					code := ""
					if database.IsDiskFull(err) {
						code = ipc.CodeDiskFull
					}
					out.ErrorCode("", ipc.EventIndexError, code, err.Error())
					return
				}
				// Closes the connection that wrote the index, and its big cache.
				db.Trim()
				memory.Trim()
				out.OK("", ipc.EventIndexDone, nil, stats)
			}(req.ID)

		default:
			out.Error(req.ID, req.Type, "unknown request type")
		}
	}

	log.Println("Search backend stopping: the app closed its connection.")
}

// handleClip answers a request about the clipboard history.
func handleClip(out *ipc.Writer, clips *clipboard.Store, req ipc.Request) {
	ctx := context.Background()
	var results, data any
	var err error
	switch req.Type {
	case ipc.TypeClipAdd:
		if req.Clip == nil {
			err = errors.New("no clip")
			break
		}
		err = clips.Add(ctx, *req.Clip)
	case ipc.TypeClipSearch:
		results, err = clips.Search(ctx, req.Query, req.Limit)
	case ipc.TypeClipGet:
		data, err = clips.Get(ctx, req.ClipID)
	case ipc.TypeClipPin:
		err = clips.SetPinned(ctx, req.ClipID, req.Pinned)
	case ipc.TypeClipKeywords:
		err = clips.SetKeywords(ctx, req.ClipID, req.Keywords)
	case ipc.TypeClipDelete:
		err = clips.Delete(ctx, req.ClipID)
	case ipc.TypeClipClear:
		err = clips.Clear(ctx)
	case ipc.TypeClipWipe:
		err = clips.Wipe()
	case ipc.TypeClipStatus:
		data, err = clips.Stats(ctx)
	}
	switch {
	case errors.Is(err, clipboard.ErrNotFound):
		out.ErrorCode(req.ID, req.Type, ipc.CodeNotFound, err.Error())
	case err != nil:
		// Never the clip itself: only what went wrong.
		log.Printf("WARN: A clipboard history request (%s) failed. Details: %v", req.Type, err)
		out.Error(req.ID, req.Type, err.Error())
	default:
		out.OK(req.ID, req.Type, results, data)
	}
}

// exclusions leaves out of the results what the user's settings exclude now:
// a folder added in Settings stays in the index until a rebuild, which asks
// for administrator permission, so it's left out here meanwhile. The settings
// are read again whenever the file changes.
type exclusions struct {
	settingsPath string

	mu       sync.Mutex
	modified time.Time
	ix       *indexer.Indexer
}

func (e *exclusions) skip(path string, isDir bool) bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.settingsPath != "" {
		if info, err := os.Stat(e.settingsPath); err == nil && !info.ModTime().Equal(e.modified) {
			e.modified = info.ModTime()
			e.ix = nil
		}
	}
	if e.ix == nil {
		e.ix = indexer.New(nil, indexer.DefaultExcludedDirs, indexer.DefaultExcludedPaths, nil)
		e.ix.Apply(indexer.LoadOptions(e.settingsPath))
	}
	return e.ix.Excluded(path, isDir)
}
