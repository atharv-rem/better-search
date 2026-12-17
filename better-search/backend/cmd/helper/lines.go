// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"bufio"
	"errors"
	"io"
)

// maxRequestBytes is the longest request line read. A clip can be 1 MiB
// (clipboard.MaxBytes), and JSON escaping can make it six times longer; an
// image batch carries the text read from each image.
const maxRequestBytes = 16 << 20

// errLineTooLong is returned for a request line past maxRequestBytes. The
// line is skipped, and the next one can still be read.
var errLineTooLong = errors.New("request too long")

// lineReader reads the app's request lines. Unlike bufio.Scanner, a line
// that is too long doesn't stop the reading: one large copy mustn't take the
// backend down for the rest of the session.
type lineReader struct {
	r   *bufio.Reader
	max int
}

func newLineReader(r io.Reader, max int) *lineReader {
	return &lineReader{r: bufio.NewReaderSize(r, 64<<10), max: max}
}

// next returns the next line, without its line ending. It returns
// errLineTooLong for a line past max (which it has read past), and io.EOF
// once the input has ended.
func (l *lineReader) next() ([]byte, error) {
	var line []byte
	tooLong := false
	for {
		chunk, err := l.r.ReadSlice('\n')
		if !tooLong {
			if len(line)+len(chunk) > l.max+2 { // +2: the "\r\n" isn't counted.
				tooLong, line = true, nil
			} else {
				line = append(line, chunk...)
			}
		}
		switch {
		case errors.Is(err, bufio.ErrBufferFull):
			continue
		case err == nil:
		case errors.Is(err, io.EOF) && (len(line) > 0 || tooLong):
			// A last line with no line ending.
		default:
			return nil, err
		}
		if tooLong {
			return nil, errLineTooLong
		}
		n := len(line)
		for n > 0 && (line[n-1] == '\n' || line[n-1] == '\r') {
			n--
		}
		return line[:n], nil
	}
}
