// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

package main

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

type action int

const (
	actionSearch action = iota
	actionStatus
	actionHelp
	actionVersion
	// For the installer (hooks.nsh), so not in the help.
	actionAddToPath
	actionRemoveFromPath
)

const (
	kindDir  = "dir"
	kindFile = "file"

	defaultResults = 20
	maxResults     = 500 // search.Search gives no more
)

type options struct {
	action  action
	query   string
	content bool
	kind    string // kindDir, kindFile or empty for both
	limit   int
	json    bool
}

// parseArgs reads the command line. Options may come before, between or after
// the words, which the flag package doesn't allow.
func parseArgs(args []string) (options, error) {
	opts := options{limit: defaultResults}
	var words []string
	literal := false // after "--"
	setKind := func(kind string) error {
		if opts.kind != "" && opts.kind != kind {
			return errors.New("--dir and --file can't be used together")
		}
		opts.kind = kind
		return nil
	}

	for i := 0; i < len(args); i++ {
		arg := args[i]
		if literal || len(arg) < 2 || arg[0] != '-' {
			words = append(words, arg)
			continue
		}
		name, value, hasValue := strings.Cut(arg, "=")
		if hasValue && name != "-n" && name != "--limit" {
			return opts, fmt.Errorf("unknown option %s", arg)
		}
		switch name {
		case "--":
			literal = true
		case "-c", "--content":
			opts.content = true
		case "-d", "--dir":
			if err := setKind(kindDir); err != nil {
				return opts, err
			}
		case "-f", "--file":
			if err := setKind(kindFile); err != nil {
				return opts, err
			}
		case "--json":
			opts.json = true
		case "-n", "--limit":
			if !hasValue {
				i++
				if i == len(args) {
					return opts, fmt.Errorf("%s needs a number", name)
				}
				value = args[i]
			}
			n, err := strconv.Atoi(value)
			if err != nil || n < 1 || n > maxResults {
				return opts, fmt.Errorf("%s must be a number from 1 to %d, not %q", name, maxResults, value)
			}
			opts.limit = n
		case "-h", "--help":
			opts.action = actionHelp
			return opts, nil
		case "-v", "--version":
			opts.action = actionVersion
			return opts, nil
		case "--add-to-path":
			opts.action = actionAddToPath
			return opts, nil
		case "--remove-from-path":
			opts.action = actionRemoveFromPath
			return opts, nil
		default:
			return opts, fmt.Errorf("unknown option %s", arg)
		}
	}

	opts.query = strings.TrimSpace(strings.Join(words, " "))
	if len(args) == 0 {
		opts.action = actionHelp
		return opts, nil
	}
	if opts.query == "" {
		return opts, errors.New("no words to search for")
	}
	if opts.query == "status" && !literal && !opts.content && opts.kind == "" {
		opts.action = actionStatus
		return opts, nil
	}
	if opts.content && opts.kind == kindDir {
		return opts, errors.New("--content finds files, so it can't be used with --dir")
	}
	return opts, nil
}
