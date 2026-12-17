// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package clipboard

import (
	"bytes"
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newStore(t *testing.T) *Store {
	t.Helper()
	s := New(filepath.Join(t.TempDir(), "clipboard.db"))
	t.Cleanup(s.Close)
	return s
}

func add(t *testing.T, s *Store, kind, text string) {
	t.Helper()
	if err := s.Add(context.Background(), Clip{Kind: kind, Text: text}); err != nil {
		t.Fatalf("Add(%q): %v", text, err)
	}
	// Distinct "used" times, so the order is the order added.
	time.Sleep(2 * time.Millisecond)
}

func previews(items []Item) []string {
	out := make([]string, len(items))
	for i, it := range items {
		out[i] = it.Preview
	}
	return out
}

func search(t *testing.T, s *Store, q string) []string {
	t.Helper()
	items, err := s.Search(context.Background(), q, 50)
	if err != nil {
		t.Fatalf("Search(%q): %v", q, err)
	}
	return previews(items)
}

func equal(a, b []string) bool {
	return strings.Join(a, "\x00") == strings.Join(b, "\x00") && len(a) == len(b)
}

func TestNothingIsCreatedUntilSomethingIsCopied(t *testing.T) {
	s := newStore(t)
	if got := search(t, s, ""); len(got) != 0 {
		t.Fatalf("empty history listed %v", got)
	}
	if _, err := os.Stat(s.path); err == nil {
		t.Fatal("listing created the database")
	}
}

func TestAddSearchAndDedupe(t *testing.T) {
	s := newStore(t)
	add(t, s, KindText, "meeting notes for   Thursday\n\nagenda")
	add(t, s, KindText, "https://example.com/report?id=7")
	add(t, s, KindFiles, `C:\Users\me\Documents\budget.xlsx`)

	if got, want := search(t, s, ""), []string{`C:\Users\me\Documents\budget.xlsx`, "https://example.com/report?id=7", "meeting notes for Thursday agenda"}; !equal(got, want) {
		t.Fatalf("all = %q, want %q", got, want)
	}
	if got := search(t, s, "thur"); !equal(got, []string{"meeting notes for Thursday agenda"}) {
		t.Fatalf("prefix search = %q", got)
	}
	if got := search(t, s, "budget"); !equal(got, []string{`C:\Users\me\Documents\budget.xlsx`}) {
		t.Fatalf("file search = %q", got)
	}
	if got := search(t, s, "://"); !equal(got, []string{"https://example.com/report?id=7"}) {
		t.Fatalf("punctuation search = %q", got)
	}

	// Copying the same text again moves it to the top rather than adding it twice.
	add(t, s, KindText, "meeting notes for   Thursday\n\nagenda")
	got := search(t, s, "")
	if len(got) != 3 || got[0] != "meeting notes for Thursday agenda" {
		t.Fatalf("after copying again = %q", got)
	}

	// Empty, whitespace and oversized clips aren't kept.
	add(t, s, KindText, "   \n")
	add(t, s, KindText, strings.Repeat("x", MaxBytes+1))
	if got := search(t, s, ""); len(got) != 3 {
		t.Fatalf("kept %d clips, want 3", len(got))
	}
}

func TestNothingReadableOnDisk(t *testing.T) {
	s := newStore(t)
	secret := "hunter2-correct-horse-battery-staple"
	add(t, s, KindText, secret)
	if err := s.SetKeywords(context.Background(), firstID(t, s), "bank login"); err != nil {
		t.Fatal(err)
	}
	s.Close()
	for _, suffix := range []string{"", "-wal"} {
		data, err := os.ReadFile(s.path + suffix)
		if err != nil {
			continue
		}
		for _, needle := range []string{secret, "hunter2", "bank login"} {
			if bytes.Contains(data, []byte(needle)) {
				t.Fatalf("%q is readable in clipboard.db%s", needle, suffix)
			}
		}
	}
	// And it still reads back after reopening.
	clip, err := s.Get(context.Background(), firstID(t, s))
	if err != nil || clip.Text != secret {
		t.Fatalf("Get = %q, %v", clip.Text, err)
	}
}

func firstID(t *testing.T, s *Store) int64 {
	t.Helper()
	items, err := s.Search(context.Background(), "", 1)
	if err != nil || len(items) == 0 {
		t.Fatalf("no clips: %v", err)
	}
	return items[0].ID
}

func TestKeywordsPinsAndDelete(t *testing.T) {
	ctx := context.Background()
	s := newStore(t)
	add(t, s, KindText, "4111 1111 1111 1111")
	add(t, s, KindText, "ssh deploy@10.0.0.5")
	add(t, s, KindText, "lorem ipsum")

	items, _ := s.Search(ctx, "4111", 10)
	if len(items) != 1 {
		t.Fatalf("found %d", len(items))
	}
	card := items[0].ID
	if err := s.SetKeywords(ctx, card, "  test   card  "); err != nil {
		t.Fatal(err)
	}
	items, _ = s.Search(ctx, "card", 10)
	if len(items) != 1 || items[0].ID != card || items[0].Keywords != "test card" {
		t.Fatalf("keyword search = %+v", items)
	}

	// Pinned clips list first, even the oldest.
	if err := s.SetPinned(ctx, card, true); err != nil {
		t.Fatal(err)
	}
	if got := search(t, s, ""); got[0] != "4111 1111 1111 1111" {
		t.Fatalf("pinned not first: %q", got)
	}

	// Keywords and pins survive the index being dropped and rebuilt.
	s.Close()
	items, _ = s.Search(ctx, "card", 10)
	if len(items) != 1 || !items[0].Pinned {
		t.Fatalf("after reopening = %+v", items)
	}

	// Clear keeps the pinned ones.
	if err := s.Clear(ctx); err != nil {
		t.Fatal(err)
	}
	if got := search(t, s, ""); !equal(got, []string{"4111 1111 1111 1111"}) {
		t.Fatalf("after clear = %q", got)
	}
	if err := s.Delete(ctx, card); err != nil {
		t.Fatal(err)
	}
	if got := search(t, s, ""); len(got) != 0 {
		t.Fatalf("after delete = %q", got)
	}
	if err := s.SetPinned(ctx, card, true); err != ErrNotFound {
		t.Fatalf("pinning a deleted clip: %v", err)
	}
}

func TestOldestUnpinnedGoFirst(t *testing.T) {
	old := keep
	keep = 3
	t.Cleanup(func() { keep = old })
	ctx := context.Background()
	s := newStore(t)
	add(t, s, KindText, "one")
	items, _ := s.Search(ctx, "", 1)
	if err := s.SetPinned(ctx, items[0].ID, true); err != nil {
		t.Fatal(err)
	}
	for _, w := range []string{"two", "three", "four", "five"} {
		add(t, s, KindText, w)
	}
	if got, want := search(t, s, ""), []string{"one", "five", "four", "three"}; !equal(got, want) {
		t.Fatalf("kept %q, want %q", got, want)
	}
}

func TestWipe(t *testing.T) {
	s := newStore(t)
	add(t, s, KindText, "something")
	if err := s.Wipe(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(s.path); err == nil {
		t.Fatal("clipboard.db is still there")
	}
	if got := search(t, s, ""); len(got) != 0 {
		t.Fatalf("after wipe = %q", got)
	}
}
