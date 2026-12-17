// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"errors"
	"io"
	"strings"
	"testing"
)

func TestLineReader(t *testing.T) {
	big := strings.Repeat("x", 200<<10) // past bufio.Scanner's 64 KiB, and the reader's buffer
	huge := strings.Repeat("y", 1<<20)
	in := "a\r\n" + big + "\n" + huge + "\n\nlast"
	l := newLineReader(strings.NewReader(in), 512<<10)

	want := []struct {
		line string
		err  error
	}{
		{"a", nil},
		{big, nil},
		{"", errLineTooLong}, // skipped, and reading goes on
		{"", nil},
		{"last", nil}, // no line ending
		{"", io.EOF},
	}
	for i, w := range want {
		got, err := l.next()
		if !errors.Is(err, w.err) && err != w.err {
			t.Fatalf("line %d: error %v, want %v", i, err, w.err)
		}
		if string(got) != w.line {
			t.Fatalf("line %d: got %d bytes, want %d", i, len(got), len(w.line))
		}
	}
}
