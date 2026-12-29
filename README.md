# Better Search

[![Latest release](https://shieldcn.dev/github/atharv-rem/better-search/release.svg?variant=secondary&size=sm)](https://github.com/atharv-rem/better-search/releases/latest)
[![CI](https://shieldcn.dev/github/atharv-rem/better-search/ci.svg?workflow=ci.yml&branch=main&variant=secondary&size=sm)](https://github.com/atharv-rem/better-search/actions/workflows/ci.yml)
[![License](https://shieldcn.dev/github/atharv-rem/better-search/license.svg?variant=secondary&size=sm)](LICENSE)
[![Platform: Windows 10 and 11](https://shieldcn.dev/badge/platform-Windows%2010%20%7C%2011.svg?logo=ri%3AFaWindows&variant=secondary&size=sm)](#install)
[![Built with Tauri](https://shieldcn.dev/badge/built%20with-Tauri-27272a.svg?logo=tauri&variant=secondary&size=sm)](#architecture)

A fast search bar for Windows. Press **Alt+S** anywhere to find files and apps, search inside documents, reach your clipboard history, search the web or ask an AI.

Better Search reads your drives' file list once and keeps it up to date in the background. Searching by name never scans your disk, so results appear while you type.

![Better Search showing results for "kestrel": a folder, documents, images and code, with type filters and a preview](docs/screenshots/search.png)

## Install

1. Download `Better.Search_<version>_x64-setup.exe` from the [latest release](https://github.com/atharv-rem/better-search/releases/latest) and run it.
2. The installer isn't code-signed yet, so Windows SmartScreen may warn you. Choose **More info**, then **Run anyway**.
3. Follow the first-run setup. Building the index asks for administrator rights once (a UAC prompt).

You need Windows 10 or 11. File search covers NTFS drives.

## What it does

One bar, five modes. Press **Tab** to move between **Files**, **Web**, **Inside files**, **Ask AI** and **Clipboard**, or click a pill under the bar.

### Find files and apps

- **Every NTFS drive.** Find any file or folder by any part of its name. Several words narrow the search (`invoice 2024`).
- **Apps too.** Your Start menu apps are listed alongside your files.
- **Smart ranking.** Exact names come first, then apps, shortcuts and folders. Files you open often rise to the top.
- **File type filters.** Hold **Tab** and press **Q** to narrow results to folders, documents, images, videos, audio, code, archives or apps.
- **Previews.** See the highlighted result above the search bar: photos, video frames, PDF and Office pages, text and code files, and Word documents even without Office installed.
- **Act on a result.** **Enter** opens it and **Ctrl+Enter** shows it in Explorer (you can swap the two). Press **→** to rename it or move it to the Recycle Bin, or drag it into another window to copy it there.
- **Recent searches** are listed under the empty search box. You can turn this off, which also forgets the ones already kept.

![An image result with its preview above the search bar](docs/screenshots/preview.png)

### Search inside files

Find files by the words in them, like `tax notes`. Better Search asks Windows Search, which already indexes your documents' contents, so it adds no index of its own and nothing leaves your computer. You choose which folders Windows indexes.

**Text in images** is optional: Better Search reads the words in your screenshots and photos with Windows' own text recognition, so the same search finds them too. A new screenshot is searchable within seconds. Pick the folders, and delete what it stored at any time.

![Inside files mode listing the documents that contain "migration corridor"](docs/screenshots/inside-files.png)

### Clipboard history

Press **Ctrl+Shift+V** in the search bar, or choose **Clipboard**, to see what you copied, text and files, newest first.

- Type to search it. **Enter** pastes into the app you were in, **Ctrl+C** only copies.
- Pin clips to keep them on top (**Ctrl+P**), give them your own keywords (**Ctrl+K**) or delete them (**Ctrl+D**).
- It stays on your PC, encrypted for your Windows account. Anything a password manager marks as private is never kept.

![Clipboard history with recently copied text and the shortcuts for each clip](docs/screenshots/clipboard.png)

### Ask AI

Ask a question and the answer streams in under the bar. It can read the web first and cite what it found.

- **Use your ChatGPT Plus or Pro plan.** Choose **Continue with ChatGPT** in settings, with no API key. You manage what Better Search uses of your plan in ChatGPT's usage settings.
- **Attach files** to a ChatGPT question (PDFs, images or text files): drop them on the window, use **Attach file**, or paste with **Ctrl+V**.
- **Or bring your own key** for Google AI Studio, Groq, OpenRouter, GitHub Models, OpenAI, Claude, DeepSeek or Perplexity. OpenRouter can also be connected by signing in.
- **Or stay local** with Ollama or LM Studio.

![A ChatGPT answer streamed under the search bar](docs/screenshots/ask-ai.png)

### Search the web

- Open searches in Google, Bing, DuckDuckGo, Brave or a custom search URL, or go straight to Google AI Mode, ChatGPT, Claude or Perplexity.
- Pick the browser they open in. **Ctrl+Tab** switches browsers right in the search.
- Add an API key for Exa, Firecrawl, TinyFish or Context.dev to see results in the search window. Keys are kept in Windows Credential Manager, and settings shows each key's usage.
- Type an address, like `github.com`, to open it directly.

![Web mode, set to search Google in the default browser](docs/screenshots/web-search.png)

### Calculator

Start or end with `=` to work something out, like `=18% of 2450`. It handles exact decimals, units and percentages offline. **Enter** copies the answer.

![The calculator showing 18% of 2450 = 441 inside the search bar](docs/screenshots/calculator.png)

### Snap your windows

Press **Alt+W** to arrange windows into a layout: halves, two-thirds and a third, a half and two quarters, or quarters.

- Pick a window, app or file for each spot with the arrow keys and **Enter**, then press **Ctrl+Enter** to snap them.
- An app or file that isn't open yet is opened when the layout is applied, and its window goes to its spot.
- Windows fill the screen the search opened on, without covering the taskbar.

![Snap mode with Notepad and Paint placed, choosing what goes in the third spot](docs/screenshots/snap.png)

### Search from the terminal

The installer adds a `bs` command, for terminals, scripts and AI agents. Open a new terminal after installing.

```powershell
bs invoice 2024       # find files and folders by name
bs -c tax notes       # find files by the words inside them
bs kestrel -d -n 1    # only the best matching folder
bs invoice --json     # with sizes and dates
bs status             # the index's age, size and place
```

It prints full paths, best match first, from the same index as the app. Keep Better Search running so the index stays current. `bs --help` lists every option.

To let an AI agent such as Claude Code use it, add this to its instructions (`CLAUDE.md` or `AGENTS.md`):

> To find a file anywhere on this PC, run `bs <words from its name>`, or `bs -c <words>` to search inside files.

### Make it yours

- **Your own shortcut** in place of **Alt+S**.
- **Interface size** from 70% to 150%, on top of Windows' display scaling.
- **Search bar opacity**, to let the desktop show through.
- Results per search, previews, clearing the search when it closes, and launch at startup.
- **Updates** are checked once a day; install them from the Update page.
- **Troubleshooting** lists the warnings and errors from the last 10 days in plain words.

![General settings: launch at startup, interface size and search bar opacity](docs/screenshots/settings.png)

## Indexing

- **Always current.** A file watcher applies changes as they happen. Changes made while the app was closed, or too many at once for Windows to report (a big unzip or build), are read back from each drive's NTFS change journal, so the index catches up without a rebuild.
- **Exclusions.** Leave out whole drives, or folders by full path or by name wherever they appear. Caches and build folders are skipped by default, and settings lists exactly which ones.
- **What's using your space.** The Indexing page shows your drives' used space split by kind of file, the largest file of each kind, and how much Better Search itself takes.
- **Move the index.** If your Windows drive is short on space, the index can live on another drive and still cover all of them.
- **Rebuild** the index from settings at any time.

## Privacy

Your file index, clipboard history and settings stay on your computer, and there's no account or analytics. The app goes online only:

- when you use web search or ask an AI you set up;
- to fetch a site's icon beside a web result;
- to check GitHub for updates (the installer from Releases).

See the [privacy policy](PRIVACY.md) for what is stored and what is sent.

## Performance

Measured on a release build with an index of 213,000 files:

| | Result |
|---|---|
| RAM while in the background | 9–17 MB |
| RAM while searching (with previews) | about 105 MB |
| Alt+S until the window shows | about 30 ms |
| Typing until results show | 120–170 ms, including a deliberate 100 ms pause while you type |
| Full index of a drive (2 million file records) | about 10 seconds |

## Architecture

Better Search is a [Tauri](https://tauri.app) app: a Rust shell with a React interface drawn by WebView2. Small Go programs do the indexing and searching against a SQLite database.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg">
  <img alt="Architecture: Rust shell, Go helper, indexer and watcher around a SQLite index" src="docs/diagrams/architecture-light.svg">
</picture>

- **Indexer.** Reads each NTFS drive's Master File Table directly. That's far faster than walking folders, but it needs administrator rights, so it runs as its own short-lived program behind a UAC prompt. It skips caches and build folders (such as `node_modules`, `.git`, browser caches and `WinSxS`), plus any folders you exclude.
- **Search helper.** Answers searches against the index. It frees its memory whenever the window is hidden.
- **Command line search (`bs`).** Answers one search from the index and exits. It never changes the index.
- **File watcher.** Windows tells it about each change (`ReadDirectoryChangesW`), so it uses no CPU between changes. It keeps a bookmark in each drive's NTFS change journal (the USN journal), and moves it forward only once every change before it is in the index. At start-up, or after Windows dropped events in a burst, it reads the journal from the bookmark to find exactly what changed, files edited in place included. Reading the journal needs no administrator rights. If there is no bookmark yet, or the journal has wrapped past it, it falls back to checking folder modification times. It also tells the app about new and changed images, so their text is read right away.

### How search works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/search-dark.svg">
  <img alt="Search sequence: type, query, trigram lookup, rank, results" src="docs/diagrams/search-light.svg">
</picture>

1. **Index once.** The indexer reads every NTFS drive's file table and stores each file and folder name in a local SQLite database.
2. **Trigram index.** Names go into an FTS5 trigram full-text index, so any part of a name can be found, not just the start.
3. **No disk scans.** A name search only touches the index, never the disk.
4. **Ranking.** Exact names come first, then apps, shortcuts and folders, then other files. Files you open often rise to the top.
5. **Stay current.** The watcher applies changes as they happen, and the change journal fills in any it missed.

### Keeping the index current

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/indexing-dark.svg">
  <img alt="Index lifecycle: first run, every start, while running" src="docs/diagrams/indexing-light.svg">
</picture>

## Build from source

You need Node.js 24, Go and Rust (MSVC toolchain). From the `better-search` folder:

```powershell
npm ci
./backend/scripts/build-backend.ps1
npm run tauri dev
```

[CONTRIBUTING.md](CONTRIBUTING.md) has the full setup, the code layout and how to send a pull request. Report security problems privately, as [SECURITY.md](SECURITY.md) explains.

## License

[GPL-3.0](LICENSE), with the additional terms in [NOTICE](NOTICE). You can use, study, change and share Better Search, but anything you share that is based on it must also be GPL-3.0 with its full source. Forks, including ones that are sold, must keep the credit to Atharv Remeshan, and they can't use the Better Search name or logo, which the license doesn't cover. Releases up to v0.7.0 were MIT and stay MIT.

If you show off Better Search or a version of it (a video, post, article, portfolio or demo), please credit Atharv Remeshan and link to this repository. This is a request, not a license condition.

The bundled provider logos keep their own licenses ([lobe-icons](better-search/src/assets/logos/LOBE-ICONS-LICENSE.txt)); the ChatGPT logo is OpenAI's, used as its Sign in with ChatGPT guidelines allow.
