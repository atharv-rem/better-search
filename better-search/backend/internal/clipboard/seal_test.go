// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package clipboard

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
)

// rowData is a clip's stored bytes.
func rowData(t *testing.T, s *Store, id int64) []byte {
	t.Helper()
	s.mu.Lock()
	defer s.mu.Unlock()
	conn, err := s.open(context.Background(), false)
	if err != nil {
		t.Fatal(err)
	}
	var data []byte
	if err := conn.QueryRowContext(context.Background(), `SELECT data FROM clips WHERE id = ?`, id).Scan(&data); err != nil {
		t.Fatal(err)
	}
	return data
}

func TestLongClipsAreCompressed(t *testing.T) {
	s := newStore(t)
	code := strings.Repeat("func main() {\n\tfmt.Println(\"hello, world\")\n}\n\n", 200)
	add(t, s, KindText, code)
	data := rowData(t, s, firstID(t, s))
	if data[0] != formatGCMDeflate {
		t.Fatalf("format = %d, want deflated", data[0])
	}
	if len(data) > len(code)/10 {
		t.Fatalf("%d bytes of code stored in %d", len(code), len(data))
	}
	clip, err := s.Get(context.Background(), firstID(t, s))
	if err != nil || clip.Text != code {
		t.Fatalf("Get = %d bytes, %v", len(clip.Text), err)
	}
}

func TestShortClipsCostLittle(t *testing.T) {
	s := newStore(t)
	add(t, s, KindText, "hello")
	data := rowData(t, s, firstID(t, s))
	// {"text":"hello"} is 16 bytes; the format byte, nonce and tag 29.
	if data[0] != formatGCM || len(data) != 16+29 {
		t.Fatalf("format %d, %d bytes", data[0], len(data))
	}
}

func TestAClipCantBeMovedOntoAnother(t *testing.T) {
	s := newStore(t)
	add(t, s, KindText, "first")
	add(t, s, KindText, "second")
	items, _ := s.Search(context.Background(), "", 10)
	newer, older := items[0].ID, items[1].ID
	moved := rowData(t, s, older)
	s.mu.Lock()
	_, err := s.conn.ExecContext(context.Background(), `UPDATE clips SET data = ? WHERE id = ?`, moved, newer)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	if clip, err := s.Get(context.Background(), newer); err == nil {
		t.Fatalf("a clip moved onto another read back as %q", clip.Text)
	}
}

// A history from the first version, each clip its own DPAPI blob, is
// resealed with the data key the first time it's opened.
func TestOldClipsAreUpgraded(t *testing.T) {
	s := newStore(t)
	add(t, s, KindText, "placeholder") // creates the file and keys
	long := strings.Repeat("the quick brown fox jumps over the lazy dog. ", 40)
	ctx := context.Background()

	s.mu.Lock()
	for i, text := range []string{"old short clip", long} {
		plain, _ := json.Marshal(payload{Text: text, Keywords: map[bool]string{true: "tagged"}[i == 1]})
		sealed, err := protect(plain)
		if err != nil {
			s.mu.Unlock()
			t.Fatal(err)
		}
		_, err = s.conn.ExecContext(ctx, `INSERT INTO clips (hash, kind, data, created, used) VALUES (?, ?, ?, ?, ?)`,
			s.hash(Clip{Kind: KindText, Text: text}), KindText, sealed, i+1, i+1)
		if err != nil {
			s.mu.Unlock()
			t.Fatal(err)
		}
	}
	// And one that won't decrypt, which is left alone.
	_, err := s.conn.ExecContext(ctx, `INSERT INTO clips (hash, kind, data, created, used) VALUES (x'00', 'text', x'01020304', 0, 0)`)
	s.mu.Unlock()
	if err != nil {
		t.Fatal(err)
	}
	s.Close()

	if got := search(t, s, "quick"); len(got) != 1 {
		t.Fatalf("search after upgrade = %q", got)
	}
	if got := search(t, s, "tagged"); len(got) != 1 {
		t.Fatalf("keyword search after upgrade = %q", got)
	}
	if got := search(t, s, "old short"); !equal(got, []string{"old short clip"}) {
		t.Fatalf("search after upgrade = %q", got)
	}
	s.mu.Lock()
	var legacyRows int
	s.conn.QueryRowContext(ctx, `SELECT count(*) FROM clips WHERE substr(data, 1, 1) NOT IN (x'02', x'03')`).Scan(&legacyRows)
	s.mu.Unlock()
	if legacyRows != 1 {
		t.Fatalf("%d rows left in the old format, want just the unreadable one", legacyRows)
	}
	// Copying an upgraded clip again still finds it, as its hash didn't change.
	add(t, s, KindText, long)
	if got := search(t, s, ""); len(got) != 3 {
		t.Fatalf("after copying again = %d clips", len(got))
	}
}
