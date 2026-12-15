// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package database

import (
	"context"
	"strings"
)

// The kinds of file the settings page's storage bar is split into, by
// extension. Anything else counts as "other"; the shell adds the used space
// the index doesn't account for to it.
var storageKinds = map[string][]string{
	"apps":      {"exe", "msi", "msix", "appx", "appxbundle", "dll", "lnk", "com", "scr", "ocx", "node"},
	"documents": {"pdf", "doc", "docx", "txt", "rtf", "odt", "md", "xls", "xlsx", "csv", "ppt", "pptx", "epub", "one", "pages", "key", "numbers", "ods", "odp"},
	"images":    {"png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "tif", "tiff", "heic", "heif", "psd", "raw", "cr2", "nef", "arw", "dng", "avif", "jfif"},
	"videos":    {"mp4", "mkv", "mov", "avi", "wmv", "webm", "flv", "m4v", "mpg", "mpeg", "ts", "m2ts", "3gp"},
	"audio":     {"mp3", "wav", "flac", "aac", "ogg", "m4a", "wma", "opus", "aiff", "mid", "midi"},
	"code": {"js", "jsx", "ts", "tsx", "mjs", "cjs", "py", "pyc", "go", "rs", "rlib", "java", "class", "jar", "c", "h", "cpp", "hpp",
		"cs", "php", "rb", "html", "css", "scss", "json", "xml", "yml", "yaml", "toml", "sql", "sh", "ps1", "bat", "pdb", "obj",
		"o", "lib", "a", "pack", "idx", "wasm", "map", "lock", "nupkg", "vsix", "db", "sqlite"},
	"archives": {"zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso", "img", "vhd", "vhdx", "zst", "cab"},
	"system":   {"sys", "mui", "cat", "manifest", "etl", "evtx", "log", "dat", "bin", "tmp", "edb", "regtrans-ms", "blf", "msp", "esd", "wim"},
}

var kindByExt = func() map[string]string {
	m := map[string]string{}
	for kind, exts := range storageKinds {
		for _, e := range exts {
			m[e] = kind
		}
	}
	return m
}()

// StorageKind is one kind of file: how many, how much space, and the largest.
type StorageKind struct {
	Kind        string `json:"kind"`
	Bytes       int64  `json:"bytes"`
	Count       int64  `json:"count"`
	Largest     string `json:"largest"`
	LargestSize int64  `json:"largest_bytes"`
}

// Storage adds up the indexed files' sizes by kind (one pass over the table).
func (d *DB) Storage(ctx context.Context) ([]StorageKind, error) {
	rows, err := d.sql.QueryContext(ctx, `SELECT name, size FROM files WHERE is_dir = 0 AND size > 0`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	byKind := map[string]*StorageKind{}
	for rows.Next() {
		var name string
		var size int64
		if err := rows.Scan(&name, &size); err != nil {
			return nil, err
		}
		kind := "other"
		if dot := strings.LastIndexByte(name, '.'); dot >= 0 && dot < len(name)-1 {
			if k, ok := kindByExt[strings.ToLower(name[dot+1:])]; ok {
				kind = k
			}
		}
		k := byKind[kind]
		if k == nil {
			k = &StorageKind{Kind: kind}
			byKind[kind] = k
		}
		k.Bytes += size
		k.Count++
		if size > k.LargestSize {
			k.LargestSize, k.Largest = size, name
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]StorageKind, 0, len(byKind))
	for _, k := range byKind {
		out = append(out, *k)
	}
	return out, nil
}
