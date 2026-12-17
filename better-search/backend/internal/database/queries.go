// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package database

import (
	"context"
	"database/sql"
	"fmt"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const fileColumns = `f.id, f.parent_id, f.name, f.is_dir, f.size, f.modified_at, f.open_count, f.last_opened`

// SearchNames finds files whose names contain every term, the best limit of
// them first (see rank.go). Terms of 3+ characters use the trigram index;
// trigram MATCH can't see substrings under 3 characters, so shorter terms
// filter the matches with LIKE. When every term is short, names must start
// with the first one: a substring scan of every name takes ~0.5 s on a
// million files, a prefix lookup is instant. Cancelling ctx stops the query
// where it is.
func (d *DB) SearchNames(ctx context.Context, query string, terms []string, limit int) ([]File, error) {
	if limit <= 0 {
		return nil, nil
	}
	var long, short []string
	for _, t := range terms {
		if utf8.RuneCountInString(t) >= 3 {
			long = append(long, t)
		} else {
			short = append(short, t)
		}
	}

	// Every match is read to be ranked, and the driver's cost is per column:
	// only what ranking needs, the usage and folder flag in one number. The
	// winners' other fields are read after (fillFiles).
	var q strings.Builder
	var args []any
	q.WriteString("SELECT f.id, f.name, f.open_count << 1 | f.is_dir, coalesce(f.last_opened, 0)")
	if len(long) > 0 {
		phrases := make([]string, len(long))
		for i, t := range long {
			phrases[i] = `"` + strings.ReplaceAll(t, `"`, `""`) + `"`
		}
		q.WriteString(" FROM files_fts JOIN files f ON f.id = files_fts.rowid WHERE files_fts MATCH ?")
		args = append(args, strings.Join(phrases, " "))
	} else {
		lo := strings.ToLower(short[0])
		q.WriteString(" FROM files f WHERE f.name >= ? COLLATE NOCASE AND f.name < ? COLLATE NOCASE")
		args = append(args, lo, prefixEnd(lo))
		short = short[1:]
	}
	for _, t := range short {
		q.WriteString(` AND f.name LIKE ? ESCAPE '\'`)
		args = append(args, "%"+escapeLike(t)+"%")
	}

	rows, err := d.sql.QueryContext(ctx, q.String(), args...)
	if err != nil {
		return nil, fmt.Errorf("search: %w", err)
	}
	defer rows.Close()

	r := newRanker(query)
	top := make(topN, 0, min(limit, 1024)) // grows past it only for a huge limit with that many matches
	for rows.Next() {
		var f File
		var usage int64
		if err := rows.Scan(&f.ID, &f.Name, &usage, &f.LastOpened); err != nil {
			return nil, err
		}
		f.OpenCount, f.IsDir = usage>>1, usage&1 != 0
		top.add(r.rank(f), limit)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	files := top.files()
	return files, d.fillFiles(ctx, files)
}

const fillSQL = `SELECT id, parent_id, size, modified_at FROM files WHERE id IN (SELECT value FROM json_each(?))`

// fillFiles reads the fields SearchNames doesn't rank by.
func (d *DB) fillFiles(ctx context.Context, files []File) error {
	if len(files) == 0 {
		return nil
	}
	ids := []byte{'['}
	at := make(map[int64]int, len(files))
	for i, f := range files {
		if i > 0 {
			ids = append(ids, ',')
		}
		ids = strconv.AppendInt(ids, f.ID, 10)
		at[f.ID] = i
	}
	ids = append(ids, ']')
	s, err := d.prepared(fillSQL)
	if err != nil {
		return err
	}
	rows, err := s.QueryContext(ctx, string(ids))
	if err != nil {
		return fmt.Errorf("search: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var parent sql.NullInt64
		var size, mtime int64
		if err := rows.Scan(&id, &parent, &size, &mtime); err != nil {
			return err
		}
		f := &files[at[id]]
		f.ParentID, f.Size, f.ModifiedAt = parent.Int64, size, mtime
	}
	return rows.Err()
}

func scanFile(rows *sql.Rows) (File, error) {
	var f File
	var parent, lastOpened sql.NullInt64
	err := rows.Scan(&f.ID, &parent, &f.Name, &f.IsDir, &f.Size, &f.ModifiedAt, &f.OpenCount, &lastOpened)
	f.ParentID = parent.Int64
	f.LastOpened = lastOpened.Int64
	return f, err
}

// prefixEnd is the smallest string greater than every string starting with p.
func prefixEnd(p string) string {
	r := []rune(p)
	r[len(r)-1]++
	return string(r)
}

var likeEscaper = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func escapeLike(s string) string {
	return likeEscaper.Replace(s)
}

// MarkOpened bumps the usage stats used for ranking.
func (d *DB) MarkOpened(id int64) error {
	_, err := d.sql.Exec(`UPDATE files SET open_count = open_count + 1, last_opened = ? WHERE id = ?`,
		time.Now().Unix(), id)
	return err
}

// PathsByID returns the full path of each of ids the index has; those it
// doesn't have, or whose folders don't lead to a drive, are left out.
func (d *DB) PathsByID(ctx context.Context, ids []int64) (map[int64]string, error) {
	out := make(map[int64]string, len(ids))
	for len(ids) > 0 {
		n := min(len(ids), 5000)
		list := make([]byte, 0, n*12)
		list = append(list, '[')
		for i, id := range ids[:n] {
			if i > 0 {
				list = append(list, ',')
			}
			list = strconv.AppendInt(list, id, 10)
		}
		list = append(list, ']')
		ids = ids[n:]

		rows, err := d.sql.QueryContext(ctx, `SELECT id, coalesce(parent_id, 0), name FROM files
			WHERE id IN (SELECT value FROM json_each(?))`, string(list))
		if err != nil {
			return nil, err
		}
		var files []File
		for rows.Next() {
			var f File
			if err := rows.Scan(&f.ID, &f.ParentID, &f.Name); err != nil {
				rows.Close()
				return nil, err
			}
			files = append(files, f)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		if len(files) == 0 {
			continue
		}
		paths, err := d.Paths(ctx, files)
		if err != nil {
			return nil, err
		}
		for i, f := range files {
			if paths[i] != "" {
				out[f.ID] = paths[i]
			}
		}
	}
	return out, nil
}

// Path builds the full path of a file, e.g. C:\Users\atharv\resume.pdf.
func (d *DB) Path(f File) (string, error) {
	paths, err := d.Paths(context.Background(), []File{f})
	if err != nil {
		return "", err
	}
	if paths[0] == "" {
		return "", fmt.Errorf("%s: its folders don't lead to a drive", f.Name)
	}
	return paths[0], nil
}

// ancestorsSQL reads every folder above the ids in a JSON array, in one go.
// UNION (not UNION ALL) drops rows it has already seen, so a loop of parent
// ids, which only a damaged index has, ends the walk instead of repeating.
const ancestorsSQL = `WITH RECURSIVE dirs (id, parent_id, name) AS (
	SELECT id, parent_id, name FROM files WHERE id IN (SELECT value FROM json_each(?))
	UNION
	SELECT f.id, f.parent_id, f.name FROM files f JOIN dirs ON f.id = dirs.parent_id)
SELECT id, parent_id, name FROM dirs`

// Paths builds the full path of each file, from one query for all their
// folders: a search's results share most of them. A file whose folders don't
// lead up to a drive root (a row missing, or a loop) gets "".
func (d *DB) Paths(ctx context.Context, files []File) ([]string, error) {
	ids := []byte{'['}
	for _, f := range files {
		if f.ParentID != 0 {
			if len(ids) > 1 {
				ids = append(ids, ',')
			}
			ids = strconv.AppendInt(ids, f.ParentID, 10)
		}
	}
	ids = append(ids, ']')

	s, err := d.prepared(ancestorsSQL)
	if err != nil {
		return nil, err
	}
	rows, err := s.QueryContext(ctx, string(ids))
	if err != nil {
		return nil, fmt.Errorf("folders: %w", err)
	}
	defer rows.Close()
	type dir struct {
		parent sql.NullInt64
		name   string
	}
	dirs := map[int64]dir{}
	for rows.Next() {
		var id int64
		var r dir
		if err := rows.Scan(&id, &r.parent, &r.name); err != nil {
			return nil, err
		}
		dirs[id] = r
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// Folder id -> full path, "" for one that doesn't reach a root.
	built := map[int64]string{}
	var dirPath func(id int64) string
	dirPath = func(id int64) string {
		if p, ok := built[id]; ok {
			return p
		}
		built[id] = "" // until it's known: a loop back to here fails
		r, ok := dirs[id]
		var p string
		switch {
		case !ok:
		case !r.parent.Valid:
			p = r.name + `\`
		default:
			if parent := dirPath(r.parent.Int64); parent != "" {
				p = joinPath(parent, r.name)
			}
		}
		built[id] = p
		return p
	}

	out := make([]string, len(files))
	for i, f := range files {
		if f.ParentID == 0 {
			out[i] = f.Name + `\`
		} else if dir := dirPath(f.ParentID); dir != "" {
			out[i] = joinPath(dir, f.Name)
		}
	}
	return out, nil
}

func joinPath(dir, name string) string {
	if strings.HasSuffix(dir, `\`) {
		return dir + name
	}
	return dir + `\` + name
}

const (
	rootByNameSQL = `SELECT id FROM files WHERE parent_id IS NULL AND name = ? COLLATE NOCASE`
	// Exact first: that can use the (parent_id, name) index.
	childSQL       = `SELECT id, is_dir, size, modified_at, open_count, coalesce(last_opened, 0) FROM files WHERE parent_id = ? AND name = ?`
	childNoCaseSQL = `SELECT id, is_dir, size, modified_at, open_count, coalesce(last_opened, 0) FROM files WHERE parent_id = ? AND name = ? COLLATE NOCASE`
)

// FilesAt finds the row for each full path, like C:\Users\me\a.txt, walking
// down one folder at a time as Changes.FindByPath does. A path the index
// doesn't have gets a File with ID 0. Folders on the way are looked up once
// for all the paths: they share most of them. Name is the path's last part.
func (d *DB) FilesAt(ctx context.Context, paths []string) ([]File, error) {
	out := make([]File, len(paths))
	dirs := map[string]int64{} // lower-cased folder path -> id, 0 when missing
	for i, p := range paths {
		p = strings.TrimRight(p, `\`)
		cut := strings.LastIndexByte(p, '\\')
		if cut < 0 {
			continue
		}
		out[i].Name = p[cut+1:]
		dir, err := d.dirID(ctx, p[:cut], dirs)
		if err != nil {
			return nil, err
		}
		if dir == 0 {
			continue
		}
		f, err := d.child(ctx, dir, out[i].Name)
		if err != nil {
			return nil, err
		}
		if f.ID != 0 {
			f.Name, f.ParentID = out[i].Name, dir
			out[i] = f
		}
	}
	return out, nil
}

// dirID is the id of a folder, from memo where a path before has passed
// through it; 0 when the index doesn't have it.
func (d *DB) dirID(ctx context.Context, path string, memo map[string]int64) (int64, error) {
	key := strings.ToLower(path)
	if id, ok := memo[key]; ok {
		return id, nil
	}
	var id int64
	cut := strings.LastIndexByte(path, '\\')
	if cut < 0 {
		s, err := d.prepared(rootByNameSQL)
		if err != nil {
			return 0, err
		}
		if err := s.QueryRowContext(ctx, path).Scan(&id); err != nil && err != sql.ErrNoRows {
			return 0, err
		}
	} else {
		parent, err := d.dirID(ctx, path[:cut], memo)
		if err != nil {
			return 0, err
		}
		if parent != 0 {
			f, err := d.child(ctx, parent, path[cut+1:])
			if err != nil {
				return 0, err
			}
			if f.IsDir {
				id = f.ID
			}
		}
	}
	memo[key] = id
	return id, nil
}

// child is the row named name in the folder parent, by exact name and then
// ignoring case; ID 0 when there's none.
func (d *DB) child(ctx context.Context, parent int64, name string) (File, error) {
	var f File
	for _, q := range [2]string{childSQL, childNoCaseSQL} {
		s, err := d.prepared(q)
		if err != nil {
			return f, err
		}
		err = s.QueryRowContext(ctx, parent, name).Scan(&f.ID, &f.IsDir, &f.Size, &f.ModifiedAt, &f.OpenCount, &f.LastOpened)
		if err == nil {
			return f, nil
		}
		if err != sql.ErrNoRows {
			return f, err
		}
	}
	return File{}, nil
}
