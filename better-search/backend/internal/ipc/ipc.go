// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// Package ipc is the JSON-lines protocol between Tauri and the backend:
// one request per line on stdin, one response or event per line on stdout.
package ipc

import (
	"encoding/json"
	"io"
	"sync"

	"better-search/backend/internal/clipboard"
	"better-search/backend/internal/images"
)

// Request types.
const (
	TypeSearch  = "search"  // {query, limit}
	TypeContent = "content" // {query, limit, with_images}: files containing the words, from Windows Search and images.db
	TypeOpen    = "open"    // {file_id}: user opened a result, bump its ranking
	// The app renamed or deleted a result itself: the index has it at once,
	// rather than once the watcher hears of it. No data in the reply.
	TypeRenamed = "renamed" // {file_id, name}
	TypeDeleted = "deleted" // {file_id}
	TypeStatus  = "status"  // index state
	TypeReindex = "reindex" // rebuild the whole index; shows the UAC prompt
	TypeTrim    = "trim"    // the app's windows are hidden: free memory until the next request; no reply
	TypeStorage = "storage" // the indexed files' sizes by kind, as data.kinds
	// The folders always left out of the index, as data.names (skipped
	// anywhere) and data.paths (from a drive's root, "*" any one folder).
	TypeExclusions = "exclusions"

	// Text in images (images.db), read by the shell with Windows' OCR.
	TypeImagesScan   = "images_scan"   // {folders}: the images to read, as data.pending; forgets ones gone
	TypeImagesCheck  = "images_check"  // {folders, paths}: those of paths to read, as data.pending
	TypeImagesAdd    = "images_add"    // {images}: store what was read
	TypeImagesStatus = "images_status" // what's stored, as data
	TypeImagesDelete = "images_delete" // delete images.db

	// The clipboard history (clipboard.db), watched by the shell.
	TypeClipAdd      = "clip_add"      // {clip}: something was copied
	TypeClipSearch   = "clip_search"   // {query, limit}: matching clips as results, pinned then newest first
	TypeClipGet      = "clip_get"      // {clip_id}: the whole clip, as data
	TypeClipPin      = "clip_pin"      // {clip_id, pinned}
	TypeClipKeywords = "clip_keywords" // {clip_id, keywords}
	TypeClipDelete   = "clip_delete"   // {clip_id}
	TypeClipClear    = "clip_clear"    // delete every clip but the pinned ones
	TypeClipWipe     = "clip_wipe"     // delete clipboard.db, pinned clips too
	TypeClipStatus   = "clip_status"   // what's kept, as data
)

// Event types sent without a request.
const (
	EventIndexProgress = "index_progress"
	EventIndexDone     = "index_done"
	EventIndexError    = "index_error"
)

// Error codes.
const (
	CodeAdminDenied = "admin_denied"      // user declined the UAC prompt
	CodeBusy        = "busy"              // indexing already running
	CodeDiskFull    = "disk_full"         // the index's drive is out of space
	CodeSuperseded  = "superseded"        // a newer search came in before this one finished
	CodeNoWinSearch = "no_windows_search" // Windows Search is off, so contents can't be searched
	CodeNotFound    = "not_found"         // the clip was deleted meanwhile
)

type Request struct {
	ID     string `json:"id,omitempty"` // echoed back so the caller can match responses
	Type   string `json:"type"`         // empty means "search", for older callers
	Query  string `json:"query,omitempty"`
	Limit  int    `json:"limit,omitempty"`
	FileID int64  `json:"file_id,omitempty"`
	Name   string `json:"name,omitempty"` // renamed: the new name

	WithImages bool           `json:"with_images,omitempty"` // content: include images' text (image indexing is on)
	Folders    []string       `json:"folders,omitempty"`     // images_scan, images_check
	Paths      []string       `json:"paths,omitempty"`       // images_check
	Images     []images.Image `json:"images,omitempty"`      // images_add

	Clip     *clipboard.Clip `json:"clip,omitempty"`     // clip_add
	ClipID   int64           `json:"clip_id,omitempty"`  // clip_get, clip_pin, clip_keywords, clip_delete
	Pinned   bool            `json:"pinned,omitempty"`   // clip_pin
	Keywords string          `json:"keywords,omitempty"` // clip_keywords
}

type Status struct {
	Indexing   bool  `json:"indexing"`
	IndexedAt  int64 `json:"indexed_at"` // unix seconds, 0 = never
	FileCount  int64 `json:"file_count"`
	CacheBytes int64 `json:"cache_bytes"` // SQLite page cache in memory, all connections
	CacheLimit int64 `json:"cache_limit"` // the most each connection's page cache may hold
	Stale      bool  `json:"stale"`       // the watcher missed changes; a full index would fix it
}

type Response struct {
	ID      string `json:"id,omitempty"`
	Type    string `json:"type"`
	Status  string `json:"status"` // "ok" or "error"
	Results any    `json:"results,omitempty"`
	Data    any    `json:"data,omitempty"`
	Error   string `json:"error,omitempty"`
	Code    string `json:"code,omitempty"` // machine-readable error, e.g. CodeAdminDenied
}

// Writer serialises responses so search replies and indexing events from
// different goroutines never interleave on stdout.
type Writer struct {
	mu  sync.Mutex
	enc *json.Encoder
}

func NewWriter(w io.Writer) *Writer {
	return &Writer{enc: json.NewEncoder(w)}
}

func (w *Writer) Send(r Response) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.enc.Encode(r)
}

func (w *Writer) OK(id, typ string, results, data any) {
	w.Send(Response{ID: id, Type: typ, Status: "ok", Results: results, Data: data})
}

func (w *Writer) Error(id, typ, msg string) {
	w.Send(Response{ID: id, Type: typ, Status: "error", Error: msg})
}

func (w *Writer) ErrorCode(id, typ, code, msg string) {
	w.Send(Response{ID: id, Type: typ, Status: "error", Error: msg, Code: code})
}
