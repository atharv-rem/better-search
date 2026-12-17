// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package clipboard

import (
	"fmt"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Ties the blobs to this use, so another app's DPAPI data for this user
// doesn't open as a clip, nor a clip as theirs.
var entropy = []byte("better-search clipboard history v1")

// protect encrypts data for the signed-in Windows user (DPAPI): only they,
// on this PC, can read it back.
func protect(data []byte) ([]byte, error) {
	return crypt(data, true)
}

func unprotect(data []byte) ([]byte, error) {
	return crypt(data, false)
}

func crypt(data []byte, encrypt bool) ([]byte, error) {
	in := blob(data)
	salt := blob(entropy)
	var out windows.DataBlob
	var err error
	if encrypt {
		err = windows.CryptProtectData(&in, nil, &salt, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	} else {
		err = windows.CryptUnprotectData(&in, nil, &salt, 0, nil, windows.CRYPTPROTECT_UI_FORBIDDEN, &out)
	}
	if err != nil {
		return nil, fmt.Errorf("clipboard: dpapi: %w", err)
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))
	return append([]byte(nil), unsafe.Slice(out.Data, out.Size)...), nil
}

func blob(b []byte) windows.DataBlob {
	if len(b) == 0 {
		return windows.DataBlob{}
	}
	return windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}
