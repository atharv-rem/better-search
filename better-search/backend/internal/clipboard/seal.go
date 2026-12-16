// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package clipboard

import (
	"bytes"
	"compress/flate"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
)

// How a clip is stored. Each row is sealed with AES-256-GCM under one random
// key, the "data key", which is itself sealed for the Windows user with DPAPI
// and kept in meta. That costs 29 bytes a clip; sealing every clip with DPAPI
// itself, as the first version did, cost about 220.
//
// A row is: one format byte, the 12-byte nonce, then the sealed JSON of the
// payload (deflated first when that makes it smaller: it has to happen before
// sealing, as sealed bytes look random and don't compress). The format byte and
// the clip's hash are authenticated with it, so a row can't be moved onto
// another clip's or have its format byte changed.
const (
	formatGCM        byte = 2 // sealed JSON
	formatGCMDeflate byte = 3 // sealed deflated JSON

	// Below this, deflate's own framing outweighs what it saves.
	compressFrom = 128
	// The most a row may inflate to: a clip's JSON is at most MaxBytes of text
	// and its escaping, keywords on top.
	maxPlain = 8 * MaxBytes
)

// legacy reports a row sealed by the first version, a DPAPI blob of the JSON.
// Those start with DPAPI's version, 1, which no sealed row does.
func legacy(data []byte) bool {
	return len(data) > 0 && data[0] != formatGCM && data[0] != formatGCMDeflate
}

func newAEAD(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

func (s *Store) seal(p payload, hash []byte) ([]byte, error) {
	plain, err := json.Marshal(p)
	if err != nil {
		return nil, err
	}
	format := formatGCM
	if len(plain) >= compressFrom {
		if packed, err := deflate(plain); err == nil && len(packed) < len(plain) {
			plain, format = packed, formatGCMDeflate
		}
	}
	nonceSize := s.aead.NonceSize()
	out := make([]byte, 1+nonceSize, 1+nonceSize+len(plain)+s.aead.Overhead())
	out[0] = format
	if _, err := rand.Read(out[1:]); err != nil {
		return nil, err
	}
	return s.aead.Seal(out, out[1:], plain, additional(format, hash)), nil
}

func (s *Store) unseal(data, hash []byte) (payload, error) {
	var p payload
	if legacy(data) {
		plain, err := unprotect(data)
		if err != nil {
			return p, err
		}
		return p, json.Unmarshal(plain, &p)
	}
	nonceSize := s.aead.NonceSize()
	if len(data) < 1+nonceSize+s.aead.Overhead() {
		return p, errors.New("clipboard: clip too short")
	}
	format := data[0]
	plain, err := s.aead.Open(nil, data[1:1+nonceSize], data[1+nonceSize:], additional(format, hash))
	if err != nil {
		return p, fmt.Errorf("clipboard: open clip: %w", err)
	}
	if format == formatGCMDeflate {
		if plain, err = inflate(plain); err != nil {
			return p, err
		}
	}
	return p, json.Unmarshal(plain, &p)
}

func additional(format byte, hash []byte) []byte {
	return append([]byte{format}, hash...)
}

// The compressors keep a few hundred KB of tables each: pooled, so copying
// doesn't make a new set every time, and dropped by the GC when idle, so the
// helper doesn't hold them.
var (
	writers = sync.Pool{New: func() any {
		w, _ := flate.NewWriter(nil, flate.DefaultCompression)
		return w
	}}
	readers = sync.Pool{New: func() any { return flate.NewReader(nil) }}
)

func deflate(plain []byte) ([]byte, error) {
	var buf bytes.Buffer
	w := writers.Get().(*flate.Writer)
	defer writers.Put(w)
	w.Reset(&buf)
	if _, err := w.Write(plain); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func inflate(packed []byte) ([]byte, error) {
	r := readers.Get().(io.ReadCloser)
	defer readers.Put(r)
	if err := r.(flate.Resetter).Reset(bytes.NewReader(packed), nil); err != nil {
		return nil, err
	}
	plain, err := io.ReadAll(io.LimitReader(r, maxPlain+1))
	if err != nil {
		return nil, fmt.Errorf("clipboard: inflate clip: %w", err)
	}
	if len(plain) > maxPlain {
		return nil, errors.New("clipboard: clip inflates too far")
	}
	return plain, nil
}
