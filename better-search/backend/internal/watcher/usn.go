// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package watcher

// NTFS's change journal (USN journal). Every NTFS volume logs each change to
// a file (created, written, renamed, deleted, attributes) with a growing
// number, its USN. The watcher keeps a bookmark per drive, the USN up to
// which the index is known to be current, and after events were lost, or at
// start, reads the journal from there: exactly what changed, edits in place
// included, rather than guessing from folder times (catchup.go).
//
// It needs no administrator rights: FSCTL_READ_UNPRIVILEGED_USN_JOURNAL
// (Windows 10 1709 and later) reads it through a handle on the drive's root
// folder, opened with no access rights. (The volume itself, \.\C:, can't
// be opened without them.)

import (
	"encoding/binary"
	"errors"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	fsctlQueryUsnJournal            = 0x000900f4
	fsctlReadUnprivilegedUsnJournal = 0x000903ab
	usnBufferSize                   = 64 << 10
)

var (
	errNoJournal = errors.New("the drive has no change journal")
	errBehind    = errors.New("the change journal was already cleared past the point the watcher had read up to")
)

// journal is an open volume's change journal.
type journal struct {
	h    windows.Handle
	id   uint64 // changes when the journal is deleted and made again: bookmarks for another id mean nothing
	low  int64  // the oldest USN still in the journal
	next int64  // the USN the next change will get
}

// openJournal opens drive's ("C:") change journal.
func openJournal(drive string) (*journal, error) {
	name, err := windows.UTF16PtrFromString(drive + `\`)
	if err != nil {
		return nil, err
	}
	h, err := windows.CreateFile(name, 0,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return nil, err
	}
	j := &journal{h: h}
	if err := j.query(); err != nil {
		windows.CloseHandle(h)
		return nil, err
	}
	return j, nil
}

func (j *journal) Close() { windows.CloseHandle(j.h) }

// usnJournalData is USN_JOURNAL_DATA_V0.
type usnJournalData struct {
	UsnJournalID    uint64
	FirstUsn        int64
	NextUsn         int64
	LowestValidUsn  int64
	MaxUsn          int64
	MaximumSize     uint64
	AllocationDelta uint64
}

// query refreshes the journal's id and range.
func (j *journal) query() error {
	var d usnJournalData
	var n uint32
	err := windows.DeviceIoControl(j.h, fsctlQueryUsnJournal, nil, 0,
		(*byte)(unsafe.Pointer(&d)), uint32(unsafe.Sizeof(d)), &n, nil)
	if errors.Is(err, windows.ERROR_JOURNAL_NOT_ACTIVE) || errors.Is(err, windows.ERROR_JOURNAL_DELETE_IN_PROGRESS) {
		return errNoJournal
	}
	if err != nil {
		return err
	}
	j.id, j.low, j.next = d.UsnJournalID, d.FirstUsn, d.NextUsn
	return nil
}

// readUsnJournalData is READ_USN_JOURNAL_DATA_V1.
type readUsnJournalData struct {
	StartUsn          int64
	ReasonMask        uint32
	ReturnOnlyOnClose uint32
	Timeout           uint64
	BytesToWaitFor    uint64
	UsnJournalID      uint64
	MinMajorVersion   uint16
	MaxMajorVersion   uint16
}

// change is one journal record: which file changed, and in which folder.
// References are NTFS file references; their low 48 bits are the MFT record
// number the index's ids are made from. (Read without administrator rights,
// records come without the file's name: the path comes from the reference,
// pathOf, or from the index.)
type change struct {
	ref, parent uint64
	usn         int64
}

// read calls fn for each change from usn up to (not including) until. It
// fails with errBehind when the journal has been cleared past usn, or
// recreated: the changes in between are gone.
func (j *journal) read(usn, until int64, fn func(change) error) error {
	if usn < j.low {
		return errBehind
	}
	buf := make([]byte, usnBufferSize)
	in := readUsnJournalData{
		StartUsn:        usn,
		ReasonMask:      0xFFFFFFFF,
		UsnJournalID:    j.id,
		MinMajorVersion: 2,
		MaxMajorVersion: 2, // 64-bit file references, as the index's ids
	}
	for in.StartUsn < until {
		var n uint32
		err := windows.DeviceIoControl(j.h, fsctlReadUnprivilegedUsnJournal,
			(*byte)(unsafe.Pointer(&in)), uint32(unsafe.Sizeof(in)), &buf[0], uint32(len(buf)), &n, nil)
		if errors.Is(err, windows.ERROR_JOURNAL_ENTRY_DELETED) || errors.Is(err, windows.ERROR_INVALID_PARAMETER) && in.StartUsn < j.low {
			return errBehind
		}
		if errors.Is(err, windows.ERROR_JOURNAL_NOT_ACTIVE) || errors.Is(err, windows.ERROR_JOURNAL_DELETE_IN_PROGRESS) {
			return errNoJournal
		}
		if err != nil {
			return err
		}
		if n < 8 {
			return nil
		}
		next := int64(binary.LittleEndian.Uint64(buf))
		for off := uint32(8); off+60 <= n; {
			rec := buf[off:n]
			length := binary.LittleEndian.Uint32(rec)
			if length < 60 || length > uint32(len(rec)) {
				break
			}
			if binary.LittleEndian.Uint16(rec[4:]) == 2 {
				c := change{
					ref:    binary.LittleEndian.Uint64(rec[8:]),
					parent: binary.LittleEndian.Uint64(rec[16:]),
					usn:    int64(binary.LittleEndian.Uint64(rec[24:])),
				}
				if c.usn >= until {
					return nil
				}
				if err := fn(c); err != nil {
					return err
				}
			}
			off += length
		}
		if next <= in.StartUsn {
			return nil // nothing more
		}
		in.StartUsn = next
	}
	return nil
}

// fileIDDescriptor is FILE_ID_DESCRIPTOR with a 64-bit file id.
type fileIDDescriptor struct {
	Size uint32
	Type uint32 // 0: FileIdType
	ID   [16]byte
}

var procOpenFileByID = windows.NewLazySystemDLL("kernel32.dll").NewProc("OpenFileById")

// pathOf returns where the file with reference ref is now, or false if it's
// gone (or can't be opened). hint is any handle on the same volume.
func pathOf(hint windows.Handle, ref uint64) (string, bool) {
	d := fileIDDescriptor{Size: uint32(unsafe.Sizeof(fileIDDescriptor{}))}
	binary.LittleEndian.PutUint64(d.ID[:], ref)
	r, _, _ := procOpenFileByID.Call(uintptr(hint), uintptr(unsafe.Pointer(&d)),
		windows.FILE_READ_ATTRIBUTES,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
		0, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT)
	h := windows.Handle(r)
	if h == windows.InvalidHandle {
		return "", false
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, windows.MAX_LONG_PATH)
	n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0 /* FILE_NAME_NORMALIZED | VOLUME_NAME_DOS */)
	if err != nil || n == 0 || int(n) > len(buf) {
		return "", false
	}
	p := windows.UTF16ToString(buf[:n])
	// \\?\C:\... -> C:\...
	if len(p) > 4 && p[:4] == `\\?\` {
		p = p[4:]
	}
	return p, true
}
