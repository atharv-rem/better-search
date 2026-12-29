// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

// updateUserPath adds bs.exe's folder to the user's PATH, or takes it out.
// The installer has bs do this because NSIS cuts strings at 1024 characters,
// which would lose the end of a long PATH.
func updateUserPath(add bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	changed, err := updatePathIn("Environment", filepath.Dir(exe), add)
	if changed {
		announceEnvironment()
	}
	return err
}

// updatePathIn adds or removes dir in the Path value of a key of the current
// user's, and reports whether that changed it.
func updatePathIn(keyPath, dir string, add bool) (bool, error) {
	key, _, err := registry.CreateKey(registry.CURRENT_USER, keyPath, registry.QUERY_VALUE|registry.SET_VALUE)
	if err != nil {
		return false, err
	}
	defer key.Close()
	// Anything but "not there" must stop here, or PATH would be overwritten.
	old, kind, err := key.GetStringValue("Path")
	if errors.Is(err, registry.ErrNotExist) {
		old, kind = "", registry.EXPAND_SZ
	} else if err != nil {
		return false, err
	}

	changed := withoutDir(old, dir)
	if add {
		changed = withDir(old, dir)
	}
	if changed == old {
		return false, nil
	}
	// Kept as the type it was: only EXPAND_SZ has its %VARIABLES% filled in.
	if kind == registry.EXPAND_SZ {
		err = key.SetExpandStringValue("Path", changed)
	} else {
		err = key.SetStringValue("Path", changed)
	}
	return err == nil, err
}

// withDir is path with dir at the end, unless it's in there already. At the
// end, so it never hides another program called bs.
func withDir(path, dir string) string {
	for _, entry := range strings.Split(path, ";") {
		if sameDir(entry, dir) {
			return path
		}
	}
	if path == "" || strings.HasSuffix(path, ";") {
		return path + dir
	}
	return path + ";" + dir
}

// withoutDir is path without dir, every other entry left exactly as it was.
func withoutDir(path, dir string) string {
	entries := strings.Split(path, ";")
	kept := make([]string, 0, len(entries))
	for _, entry := range entries {
		if !sameDir(entry, dir) {
			kept = append(kept, entry)
		}
	}
	return strings.Join(kept, ";")
}

func sameDir(entry, dir string) bool {
	entry = strings.Trim(strings.TrimSpace(entry), `"`)
	if expanded, err := registry.ExpandString(entry); err == nil {
		entry = expanded
	}
	return entry != "" && strings.EqualFold(strings.TrimRight(entry, `\`), strings.TrimRight(dir, `\`))
}

// announceEnvironment tells Explorer that PATH changed, so terminals opened
// from now on have it without signing out.
func announceEnvironment() {
	const (
		hwndBroadcast   = 0xffff
		wmSettingChange = 0x001a
		smtoAbortIfHung = 0x0002
		timeoutMs       = 1000
	)
	name, err := windows.UTF16PtrFromString("Environment")
	if err != nil {
		return
	}
	windows.NewLazySystemDLL("user32.dll").NewProc("SendMessageTimeoutW").Call(
		hwndBroadcast, wmSettingChange, 0, uintptr(unsafe.Pointer(name)), smtoAbortIfHung, timeoutMs, 0)
}

// watcherRunning reports whether the app's file watcher is, and so whether
// the index is being kept current.
func watcherRunning() bool {
	snapshot, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return true // can't tell: don't warn for nothing
	}
	defer windows.CloseHandle(snapshot)
	entry := windows.ProcessEntry32{Size: uint32(unsafe.Sizeof(windows.ProcessEntry32{}))}
	for err = windows.Process32First(snapshot, &entry); err == nil; err = windows.Process32Next(snapshot, &entry) {
		if strings.EqualFold(windows.UTF16ToString(entry.ExeFile[:]), "better-search-watcher.exe") {
			return true
		}
	}
	return false
}
