// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// Package clipboard keeps the history of what the user copied, so the search
// window can find it again. The app's shell watches the clipboard (a Windows
// window message) and hands each new copy to Add; this package stores it.
//
// What was copied is often private, so nothing readable is written to disk:
// each clip is compressed and encrypted (see seal.go) in clipboard.db, next to
// the search index, under a key only the signed-in Windows user can unlock
// (DPAPI), and duplicates are found by a keyed hash rather than by the text. The full-text index (FTS5) is built in memory
// from the decrypted clips when the history is first searched, and dropped
// again with Close, which the app calls whenever its windows are hidden.
package clipboard

import (
	"context"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	_ "modernc.org/sqlite"
)

const schemaSQL = `
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value BLOB NOT NULL
);
CREATE TABLE IF NOT EXISTS clips (
    id      INTEGER PRIMARY KEY,
    hash    BLOB    NOT NULL UNIQUE,  -- HMAC of kind and text, with the key in meta
    kind    TEXT    NOT NULL,         -- KindText or KindFiles
    data    BLOB    NOT NULL,         -- the payload, sealed (seal.go)
    pinned  INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL,         -- unix ms, first copied
    used    INTEGER NOT NULL          -- unix ms, last copied (or pasted from the history)
);
CREATE INDEX IF NOT EXISTS clips_used ON clips (pinned, used);`

// The search index, in memory only: it holds the clips' words in the clear.
const mirrorSQL = `
ATTACH DATABASE ':memory:' AS mem;
CREATE VIRTUAL TABLE mem.clips_fts USING fts5 (
    text,
    keywords,
    tokenize = 'unicode61 remove_diacritics 2'
);`

const (
	// KindText is copied text; KindFiles is files copied in Explorer, their
	// paths one per line.
	KindText  = "text"
	KindFiles = "files"

	// MaxBytes is the largest clip kept: past it, it's a file's worth of text
	// that's better found as the file.
	MaxBytes = 1 << 20
	// Only the start of a long clip is searched, so a few huge ones can't
	// fill the memory the index takes.
	indexBytes = 32 << 10
	// What a row shows of a clip.
	previewRunes = 300
	// MaxKeywords is the longest the user's own keywords for a clip may be.
	MaxKeywords = 200
)

// Clip is one copy, as the shell hands it to Add and Get gives it back.
type Clip struct {
	Kind string `json:"kind"`
	Text string `json:"text"`
}

// Item is a clip as the history lists it.
type Item struct {
	ID       int64  `json:"id"`
	Kind     string `json:"kind"`
	Preview  string `json:"preview"` // the start of the text, whitespace collapsed for text
	Keywords string `json:"keywords"`
	Pinned   bool   `json:"pinned"`
	Created  int64  `json:"created"`
	Used     int64  `json:"used"`
	Chars    int    `json:"chars"`
	Lines    int    `json:"lines"`
}

// Stats is what the history holds.
type Stats struct {
	Exists bool  `json:"exists"`
	Clips  int64 `json:"clips"`
	Pinned int64 `json:"pinned"`
	Bytes  int64 `json:"bytes"` // the database's files on disk
}

// What's encrypted in a row.
type payload struct {
	Text     string `json:"text"`
	Keywords string `json:"keywords,omitempty"`
}

var ErrNotFound = errors.New("clipboard: no such clip")

// keep is how many clips are kept besides the pinned ones; the least
// recently used go first. A variable for the tests.
var keep = 1000

type Store struct {
	path string

	mu   sync.Mutex
	db   *sql.DB
	conn *sql.Conn   // the one connection: the attached in-memory index lives on it
	key  []byte      // for hash
	aead cipher.AEAD // seals the clips, with the data key
	// The decrypted clips' rows, by id, while the in-memory index is loaded;
	// nil when it isn't.
	items map[int64]*Item
}

// Path is where the history goes for the index at indexPath.
func Path(indexPath string) string {
	return filepath.Join(filepath.Dir(indexPath), "clipboard.db")
}

func New(path string) *Store {
	return &Store{path: path}
}

// open returns the connection, creating the database if create; nil, nil
// when it doesn't exist and create is false (listing mustn't make an empty one).
func (s *Store) open(ctx context.Context, create bool) (*sql.Conn, error) {
	if s.conn != nil {
		return s.conn, nil
	}
	if !create {
		if _, err := os.Stat(s.path); errors.Is(err, fs.ErrNotExist) {
			return nil, nil
		}
	}
	// secure_delete: a deleted clip's (encrypted) bytes are overwritten, not
	// left in free pages.
	db, err := sql.Open("sqlite", s.path+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)&_pragma=synchronous(NORMAL)"+
		"&_pragma=secure_delete(1)&_pragma=cache_size(-512)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	conn, err := db.Conn(ctx)
	if err != nil {
		db.Close()
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, schemaSQL); err != nil {
		conn.Close()
		db.Close()
		return nil, fmt.Errorf("clipboard: create schema: %w", err)
	}
	key, dataKey, err := loadKeys(ctx, conn)
	if err == nil {
		s.aead, err = newAEAD(dataKey)
	}
	if err == nil {
		s.db, s.conn, s.key = db, conn, key
		err = s.upgrade(ctx, conn)
	}
	if err != nil {
		s.closeLocked()
		conn.Close()
		db.Close()
		return nil, err
	}
	return conn, nil
}

// loadKeys reads the hash key and the data key, making them the first time
// (or, for a history from before the data key, just that one). A key that
// won't decrypt means the file came from another Windows user or PC: none of
// its clips can be read either, so they're dropped and new keys made.
func loadKeys(ctx context.Context, conn *sql.Conn) (hashKey, dataKey []byte, err error) {
	read := func(name string) (key []byte, foreign bool, err error) {
		var sealed []byte
		err = conn.QueryRowContext(ctx, `SELECT value FROM meta WHERE key = ?`, name).Scan(&sealed)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, false, nil
		}
		if err != nil {
			return nil, false, err
		}
		key, err = unprotect(sealed)
		return key, err != nil, nil
	}
	hashKey, foreignHash, err := read("hash_key")
	if err != nil {
		return nil, nil, err
	}
	dataKey, foreignData, err := read("data_key")
	if err != nil {
		return nil, nil, err
	}
	if foreignHash || foreignData {
		log.Printf("WARN: The clipboard history was saved by another Windows user or on another PC, so it can't be " +
			"read here; starting a new one.")
		if _, err := conn.ExecContext(ctx, `DELETE FROM clips; DELETE FROM meta`); err != nil {
			return nil, nil, err
		}
		hashKey, dataKey = nil, nil
	}
	newKey := func(name string) ([]byte, error) {
		key := make([]byte, 32)
		if _, err := rand.Read(key); err != nil {
			return nil, err
		}
		sealed, err := protect(key)
		if err != nil {
			return nil, err
		}
		_, err = conn.ExecContext(ctx, `INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`, name, sealed)
		return key, err
	}
	if hashKey == nil {
		if hashKey, err = newKey("hash_key"); err != nil {
			return nil, nil, err
		}
	}
	if dataKey == nil {
		if dataKey, err = newKey("data_key"); err != nil {
			return nil, nil, err
		}
	}
	return hashKey, dataKey, nil
}

// upgrade reseals clips saved by the first version, each its own DPAPI blob,
// with the data key, once: they come out compressed and about 190 bytes
// smaller each. A clip that won't decrypt is left as it is (load skips it).
func (s *Store) upgrade(ctx context.Context, conn *sql.Conn) error {
	rows, err := conn.QueryContext(ctx, `SELECT id FROM clips WHERE substr(data, 1, 1) NOT IN (?, ?)`,
		[]byte{formatGCM}, []byte{formatGCMDeflate})
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil || len(ids) == 0 {
		return err
	}
	if _, err := conn.ExecContext(ctx, `BEGIN`); err != nil {
		return err
	}
	resealed := 0
	for _, id := range ids {
		var hash, data []byte
		if err := conn.QueryRowContext(ctx, `SELECT hash, data FROM clips WHERE id = ?`, id).Scan(&hash, &data); err != nil {
			conn.ExecContext(ctx, `ROLLBACK`)
			return err
		}
		p, err := s.unseal(data, hash)
		if err != nil {
			continue
		}
		if data, err = s.seal(p, hash); err != nil {
			conn.ExecContext(ctx, `ROLLBACK`)
			return err
		}
		if _, err := conn.ExecContext(ctx, `UPDATE clips SET data = ? WHERE id = ?`, data, id); err != nil {
			conn.ExecContext(ctx, `ROLLBACK`)
			return err
		}
		resealed++
	}
	if _, err := conn.ExecContext(ctx, `COMMIT`); err != nil {
		conn.ExecContext(ctx, `ROLLBACK`)
		return err
	}
	if resealed > 0 {
		// Give the space the old rows took back to the disk.
		conn.ExecContext(ctx, `VACUUM; PRAGMA wal_checkpoint(TRUNCATE)`)
	}
	return nil
}

// Close drops the in-memory index and the decrypted clips with it, and closes
// the database. The next call opens it again.
func (s *Store) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closeLocked()
}

func (s *Store) closeLocked() {
	s.items = nil
	if s.conn != nil {
		s.conn.Close()
		s.conn = nil
	}
	if s.db != nil {
		s.db.Close()
		s.db = nil
	}
	s.key = nil
	s.aead = nil
}

// Wipe deletes the whole history, pinned clips too, and its file.
func (s *Store) Wipe() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closeLocked()
	for _, suffix := range []string{"", "-wal", "-shm"} {
		if err := os.Remove(s.path + suffix); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	return nil
}

func (s *Store) hash(c Clip) []byte {
	mac := hmac.New(sha256.New, s.key)
	mac.Write([]byte(c.Kind))
	mac.Write([]byte{0})
	mac.Write([]byte(c.Text))
	return mac.Sum(nil)
}

// Add records a copy: a new clip, or the one with the same text moved to the
// top. Empty clips and ones over MaxBytes aren't kept.
func (s *Store) Add(ctx context.Context, c Clip) error {
	if c.Kind != KindText && c.Kind != KindFiles {
		return fmt.Errorf("clipboard: unknown kind %q", c.Kind)
	}
	if strings.TrimSpace(c.Text) == "" || len(c.Text) > MaxBytes || !utf8.ValidString(c.Text) {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, true)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	h := s.hash(c)

	var id int64
	err = conn.QueryRowContext(ctx, `UPDATE clips SET used = ? WHERE hash = ? RETURNING id`, now, h).Scan(&id)
	if err == nil {
		if it := s.items[id]; it != nil {
			it.Used = now
		}
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	data, err := s.seal(payload{Text: c.Text}, h)
	if err != nil {
		return err
	}
	err = conn.QueryRowContext(ctx, `INSERT INTO clips (hash, kind, data, created, used) VALUES (?, ?, ?, ?, ?) RETURNING id`,
		h, c.Kind, data, now, now).Scan(&id)
	if err != nil {
		return err
	}
	if s.items != nil {
		it := newItem(id, c.Kind, payload{Text: c.Text}, false, now, now)
		if err := s.index(ctx, conn, it.ID, c.Text, ""); err != nil {
			return err
		}
		s.items[id] = it
	}
	return s.prune(ctx, conn)
}

// prune deletes the least recently used unpinned clips past keep.
func (s *Store) prune(ctx context.Context, conn *sql.Conn) error {
	rows, err := conn.QueryContext(ctx, `SELECT id FROM clips WHERE pinned = 0 ORDER BY used DESC LIMIT -1 OFFSET ?`, keep)
	if err != nil {
		return err
	}
	var old []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return err
		}
		old = append(old, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range old {
		if err := s.deleteLocked(ctx, conn, id); err != nil {
			return err
		}
	}
	return nil
}

func newItem(id int64, kind string, p payload, pinned bool, created, used int64) *Item {
	return &Item{
		ID:       id,
		Kind:     kind,
		Preview:  preview(kind, p.Text),
		Keywords: p.Keywords,
		Pinned:   pinned,
		Created:  created,
		Used:     used,
		Chars:    utf8.RuneCountInString(p.Text),
		Lines:    strings.Count(strings.TrimRight(p.Text, "\r\n"), "\n") + 1,
	}
}

// preview is the start of text for a row: on one line for text, the paths
// as they are for files (one per line).
func preview(kind, text string) string {
	if kind == KindText {
		text = strings.Join(strings.Fields(text), " ")
	}
	if utf8.RuneCountInString(text) <= previewRunes {
		return text
	}
	return string([]rune(text)[:previewRunes])
}

// load builds the in-memory index from every clip, decrypting each.
func (s *Store) load(ctx context.Context, conn *sql.Conn) error {
	if s.items != nil {
		return nil
	}
	if _, err := conn.ExecContext(ctx, mirrorSQL); err != nil {
		return fmt.Errorf("clipboard: build index: %w", err)
	}
	items := map[int64]*Item{}
	rows, err := conn.QueryContext(ctx, `SELECT id, hash, kind, data, pinned, created, used FROM clips`)
	if err != nil {
		conn.ExecContext(ctx, `DETACH DATABASE mem`)
		return err
	}
	type row struct {
		item *Item
		text string
	}
	var all []row
	unreadable := 0
	for rows.Next() {
		var (
			id, created, used int64
			kind              string
			hash, data        []byte
			pinned            bool
		)
		if err := rows.Scan(&id, &hash, &kind, &data, &pinned, &created, &used); err != nil {
			rows.Close()
			conn.ExecContext(ctx, `DETACH DATABASE mem`)
			return err
		}
		p, err := s.unseal(data, hash)
		if err != nil {
			unreadable++
			continue
		}
		// Only what's indexed is kept until the rows are done: holding every
		// clip whole (up to MaxBytes each) at once would take hundreds of MB.
		all = append(all, row{newItem(id, kind, p, pinned, created, used), indexed(p.Text)})
	}
	rows.Close()
	if unreadable > 0 {
		log.Printf("WARN: %d clips in the clipboard history couldn't be decrypted and are left out of it.", unreadable)
	}
	for _, r := range all {
		if err := s.index(ctx, conn, r.item.ID, r.text, r.item.Keywords); err != nil {
			conn.ExecContext(ctx, `DETACH DATABASE mem`)
			return err
		}
		items[r.item.ID] = r.item
	}
	s.items = items
	return nil
}

// indexed is the start of text the full-text index takes: up to indexBytes,
// cut between characters. A copy, so the whole clip it came from can go.
func indexed(text string) string {
	if len(text) <= indexBytes {
		return text
	}
	text = text[:indexBytes]
	for !utf8.ValidString(text) {
		text = text[:len(text)-1]
	}
	return strings.Clone(text)
}

func (s *Store) index(ctx context.Context, conn *sql.Conn, id int64, text, keywords string) error {
	_, err := conn.ExecContext(ctx, `INSERT INTO mem.clips_fts (rowid, text, keywords) VALUES (?, ?, ?)`, id, indexed(text), keywords)
	return err
}

// Search lists the clips matching every word of query (as prefixes of the
// clip's words or the user's keywords), or all of them for an empty query:
// pinned ones first, then the most recently used.
func (s *Store) Search(ctx context.Context, query string, limit int) ([]Item, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if conn == nil || err != nil {
		return []Item{}, err
	}
	if err := s.load(ctx, conn); err != nil {
		return nil, err
	}

	var found []*Item
	q := strings.TrimSpace(query)
	switch match := matchQuery(q); {
	case q == "":
		for _, it := range s.items {
			found = append(found, it)
		}
	case match != "":
		rows, err := conn.QueryContext(ctx, `SELECT rowid FROM mem.clips_fts WHERE clips_fts MATCH ?`, match)
		if err != nil {
			return nil, err
		}
		for rows.Next() {
			var id int64
			if err := rows.Scan(&id); err != nil {
				rows.Close()
				return nil, err
			}
			if it := s.items[id]; it != nil {
				found = append(found, it)
			}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
	default:
		// Only punctuation ("://", "->"), which the index has no words for:
		// look for it in what the rows show.
		lower := strings.ToLower(q)
		for _, it := range s.items {
			if strings.Contains(strings.ToLower(it.Preview), lower) || strings.Contains(strings.ToLower(it.Keywords), lower) {
				found = append(found, it)
			}
		}
	}

	sort.Slice(found, func(i, j int) bool {
		if found[i].Pinned != found[j].Pinned {
			return found[i].Pinned
		}
		if found[i].Used != found[j].Used {
			return found[i].Used > found[j].Used
		}
		return found[i].ID > found[j].ID
	})
	if limit > 0 && len(found) > limit {
		found = found[:limit]
	}
	out := make([]Item, len(found))
	for i, it := range found {
		out[i] = *it
	}
	return out, nil
}

// matchQuery is the FTS5 query for every word of query as a prefix: words
// split where the tokenizer splits them, so punctuation can't reach FTS5's
// own syntax.
func matchQuery(query string) string {
	var terms []string
	for _, w := range strings.FieldsFunc(query, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }) {
		terms = append(terms, `"`+w+`"*`)
		if len(terms) == 8 {
			break
		}
	}
	return strings.Join(terms, " AND ")
}

// row reads and decrypts one clip, with its hash.
func (s *Store) row(ctx context.Context, conn *sql.Conn, id int64) (string, []byte, payload, error) {
	var kind string
	var hash, data []byte
	err := conn.QueryRowContext(ctx, `SELECT kind, hash, data FROM clips WHERE id = ?`, id).Scan(&kind, &hash, &data)
	if errors.Is(err, sql.ErrNoRows) {
		return "", nil, payload{}, ErrNotFound
	}
	if err != nil {
		return "", nil, payload{}, err
	}
	p, err := s.unseal(data, hash)
	return kind, hash, p, err
}

// Get is a clip's whole text, to put back on the clipboard.
func (s *Store) Get(ctx context.Context, id int64) (Clip, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if err != nil {
		return Clip{}, err
	}
	if conn == nil {
		return Clip{}, ErrNotFound
	}
	kind, _, p, err := s.row(ctx, conn, id)
	return Clip{Kind: kind, Text: p.Text}, err
}

// SetPinned pins a clip, which keeps it past keep and lists it first, or
// unpins it.
func (s *Store) SetPinned(ctx context.Context, id int64, pinned bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if err != nil {
		return err
	}
	if conn == nil {
		return ErrNotFound
	}
	res, err := conn.ExecContext(ctx, `UPDATE clips SET pinned = ? WHERE id = ?`, pinned, id)
	if err != nil {
		return err
	}
	if n, _ := res.RowsAffected(); n == 0 {
		return ErrNotFound
	}
	if it := s.items[id]; it != nil {
		it.Pinned = pinned
	}
	if !pinned {
		return s.prune(ctx, conn)
	}
	return nil
}

// SetKeywords sets the user's own words for a clip, searched with its text.
func (s *Store) SetKeywords(ctx context.Context, id int64, keywords string) error {
	keywords = strings.Join(strings.Fields(keywords), " ")
	if utf8.RuneCountInString(keywords) > MaxKeywords {
		keywords = string([]rune(keywords)[:MaxKeywords])
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if err != nil {
		return err
	}
	if conn == nil {
		return ErrNotFound
	}
	_, hash, p, err := s.row(ctx, conn, id)
	if err != nil {
		return err
	}
	p.Keywords = keywords
	data, err := s.seal(p, hash)
	if err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, `UPDATE clips SET data = ? WHERE id = ?`, data, id); err != nil {
		return err
	}
	if it := s.items[id]; it != nil {
		if _, err := conn.ExecContext(ctx, `DELETE FROM mem.clips_fts WHERE rowid = ?`, id); err != nil {
			return err
		}
		if err := s.index(ctx, conn, id, p.Text, keywords); err != nil {
			return err
		}
		it.Keywords = keywords
	}
	return nil
}

// Delete removes one clip.
func (s *Store) Delete(ctx context.Context, id int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if conn == nil || err != nil {
		return err
	}
	return s.deleteLocked(ctx, conn, id)
}

func (s *Store) deleteLocked(ctx context.Context, conn *sql.Conn, id int64) error {
	if _, err := conn.ExecContext(ctx, `DELETE FROM clips WHERE id = ?`, id); err != nil {
		return err
	}
	if s.items != nil {
		delete(s.items, id)
		if _, err := conn.ExecContext(ctx, `DELETE FROM mem.clips_fts WHERE rowid = ?`, id); err != nil {
			return err
		}
	}
	return nil
}

// Clear deletes every clip but the pinned ones.
func (s *Store) Clear(ctx context.Context) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(ctx, false)
	if conn == nil || err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, `DELETE FROM clips WHERE pinned = 0`); err != nil {
		return err
	}
	// Rebuilt from what's left on the next search.
	if s.items != nil {
		s.items = nil
		if _, err := conn.ExecContext(ctx, `DETACH DATABASE mem`); err != nil {
			return err
		}
	}
	_, err = conn.ExecContext(ctx, `VACUUM; PRAGMA wal_checkpoint(TRUNCATE)`)
	return err
}

// Stats counts what's kept, without creating the history.
func (s *Store) Stats(ctx context.Context) (Stats, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var st Stats
	conn, err := s.open(ctx, false)
	if conn == nil || err != nil {
		return st, err
	}
	st.Exists = true
	conn.ExecContext(ctx, `PRAGMA wal_checkpoint(TRUNCATE)`)
	for _, suffix := range []string{"", "-wal"} {
		if info, err := os.Stat(s.path + suffix); err == nil {
			st.Bytes += info.Size()
		}
	}
	err = conn.QueryRowContext(ctx, `SELECT count(*), count(*) FILTER (WHERE pinned) FROM clips`).Scan(&st.Clips, &st.Pinned)
	return st, err
}
