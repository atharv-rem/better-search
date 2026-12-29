# Contributing to Better Search

Thanks for helping out. Bug reports, ideas and pull requests are all welcome.

By taking part you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting bugs and asking for features

Open an [issue](https://github.com/atharv-rem/better-search/issues/new/choose) and pick the bug report or feature request form. For a bug, the log entries from **Settings → Troubleshooting** usually show what went wrong, so paste in any that look related.

Security problems are the exception: report them privately, as [SECURITY.md](SECURITY.md) explains.

## Before you start on a big change

For anything more than a small fix, open an issue first and describe what you'd like to do. That way we can agree on the approach before you put time into it.

## Setting up

Better Search only runs on Windows 10 or 11, and it indexes NTFS drives. You'll need:

- [Node.js](https://nodejs.org) 24
- [Go](https://go.dev/dl/), the version in [`better-search/backend/go.mod`](better-search/backend/go.mod)
- [Rust](https://rustup.rs) stable, with the MSVC toolchain, plus the [Tauri prerequisites for Windows](https://tauri.app/start/prerequisites/) (Microsoft C++ Build Tools and WebView2)

Then, from the `better-search` folder:

```powershell
npm ci

# Build the Go search helper, file watcher, indexer and bs command into src-tauri/binaries.
# Run this again after you change anything under backend/.
./backend/scripts/build-backend.ps1

# Start the app with hot reload for the interface.
npm run tauri dev
```

The first index needs administrator rights, so Windows shows a UAC prompt for the indexer.

## How the code is laid out

| Folder | What's in it |
|---|---|
| `better-search/src` | The React interface: the search window, settings and first-run setup |
| `better-search/src-tauri` | The Rust shell: windows, the global shortcut, the tray, and talking to the Go programs |
| `better-search/backend` | The Go programs: the search helper, the file watcher, the indexer and the `bs` command |
| `docs` | Screenshots, diagrams and other material for the README |

The README's [Architecture](README.md#architecture) section explains how the pieces fit together.

## Making a pull request

1. Fork the repository and create a branch from `main`.
2. Keep each pull request to one change. A small pull request is reviewed sooner.
3. Check it builds, the same way CI does:

   ```powershell
   cd better-search
   npm run build
   cd src-tauri; cargo check --locked; cd ..
   cd backend; go vet -unsafeptr=false ./...
   ```

4. Run the app and try your change. Mention in the pull request what you tested.
5. Fill in the pull request template.

### Commit messages

Releases and the changelog are generated from commit messages, so they follow [Conventional Commits](https://www.conventionalcommits.org):

- `feat: ...` for something new a user can see, like `feat: add clipboard history search`
- `fix: ...` for a bug fix
- `chore: ...`, `docs: ...`, `refactor: ...` for anything that doesn't change the app for users

Every commit in a pull request ends up in the history, so each one needs a message in this format.

### New source files

Start every new source file with the same two-line license header the others have, for example:

```ts
// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.
```

## License

Better Search is [GPL-3.0](LICENSE), with the additional terms in [NOTICE](NOTICE). By contributing, you agree that your contribution is licensed under the same terms.
