# Better Search

A fast file search for Windows. Press **Alt+S** anywhere, type part of a file name, and press **Enter** to open it.

Better Search reads your drives' file list once and keeps it up to date in the background. Searching never scans your disk, so results appear while you type.

## Features

### File search

- **Every drive, instantly.** Finds any file or folder on your NTFS drives by any part of its name. Several words narrow the search (`invoice 2024`).
- **Inside files.** Choose **Inside files** under the search bar to find files by the words in them, like `tax notes`. It asks Windows Search, which already indexes your documents' contents, so it adds no index of its own and nothing leaves your computer. Choose which folders Windows indexes from settings.
- **Text in images.** Optionally, Better Search reads the words in your screenshots and photos with Windows' own text recognition, so a content search finds them too. A new screenshot is searchable by its words within seconds. Turn it on during setup or later in settings, pick the folders, and delete what it stored at any time. It's kept apart from the file index.
- **Apps too.** Lists your Start menu apps alongside your files.
- **Smart ranking.** Exact names come first, then apps, shortcuts and folders. Files you open often rise to the top.
- **File type filters.** Press **Tab** to narrow results to folders, documents, images, videos, audio, code, archives or apps.
- **Previews.** See the highlighted result above the search bar: photos, video frames, PDF and Office pages, text and code files, and Word documents even without Office installed.
- **Open or reveal.** **Enter** opens a result and **Ctrl+Enter** shows it in Explorer. You can swap the two in settings.
- **Clipboard history.** The Clipboard pill under the bar (or Ctrl + Shift + V) lists what you copied, text and files, newest first. Type to search it, Enter pastes into the app you were in, Ctrl + Enter only copies. Pin clips to keep them on top (Ctrl + P) and give them your own keywords to find them by (Ctrl + K). It's kept on your PC, encrypted for your Windows account, and anything a password manager marks as private is never kept.
- **Recent searches.** Your last searches are listed under the empty search box. You can turn this off, which also forgets the ones already kept.

### Typed in the search bar

- **Calculator.** Start or end with `=` to work something out, like `=12*4`. It handles exact decimals, units and percentages offline. **Enter** copies the answer.
- **Websites.** Type an address, like `github.com`, to open it in your browser.
- **Web search.** Choose **Web** under the search bar (or press **Tab**) to search the web.
  - Searches open in your choice of Google, Bing, DuckDuckGo, Brave or a custom search URL, or go straight to Google AI Mode, ChatGPT, Claude or Perplexity as a question.
  - Pick the browser they open in. **Ctrl+Tab** switches browsers right in the search.
  - Bring your own API key for Exa, Firecrawl, TinyFish or Context.dev to see web results right in the search window. Your keys are kept in Windows Credential Manager, and the settings page shows each key's usage.
- **Ask AI.** Choose **Ask AI** under the search bar to ask a question; the answer streams in under the bar, and can cite web results.
  - Use your ChatGPT Plus or Pro plan: choose **Continue with ChatGPT** in settings, with no API key. Manage what Better Search uses of your plan in ChatGPT's usage settings.
  - With ChatGPT, attach PDFs, images or text files to a question: drop them on the window, use **Attach file**, or paste them with **Ctrl+V**, files copied in Explorer and screenshots alike.
  - Or bring your own key for Google AI Studio, Groq, OpenRouter, GitHub Models, OpenAI, Claude, DeepSeek or Perplexity, or use a model on your PC with Ollama or LM Studio.

### Snap mode

- Press **Alt+W** to arrange your open windows into a layout: halves, a half and two quarters, two-thirds and a third, or quarters.
- Pick a window for each spot with the arrow keys and **Enter**, then **Ctrl+Enter** to snap them.
- Type to find an app or file for a spot. It's launched or opened when the layout is applied, and its window goes there.
- Windows fill the screen the search opened on, without covering the taskbar.

### Indexing

- **Always current.** A file watcher applies changes as they happen. Changes made while the app was closed, or too many at once for Windows to report (a big unzip or build), are read back from each drive's NTFS change journal, so the index catches up without a rebuild.
- **Exclusions.** Leave out whole drives, or folders by full path or by name wherever they appear. Caches and build folders are skipped by default, and settings lists exactly which ones.
- **What's using your space.** The Indexing page shows your drives' used space split by kind of file (apps, code, images, videos, documents and more), the largest file of each kind, and how much Better Search itself takes.
- **Move the index.** If your Windows drive is short on space, the index can live on another drive and still cover all of them.
- **Rebuild** the index from settings at any time.

### Settings and more

- **Your own shortcut.** Change **Alt+S** to any shortcut you like.
- **Interface size.** Make the search window bigger or smaller on top of Windows' display scaling.
- **Results per search**, clearing the search when it closes, and turning previews on or off.
- **Launch at startup**, with a guided first-run setup.
- **Automatic updates**, checked once a day.
- **Logs** in the Troubleshooting page, for when something goes wrong: the warnings and errors from the last 10 days, each in plain words saying what happened and what it means for you.

## Screenshots

![File search](docs/screenshots/search.png)

![Previews](docs/screenshots/preview.png)

![Web search](docs/screenshots/web-search.png)

## Architecture

Better Search is a [Tauri](https://tauri.app) app: a Rust shell with a React interface drawn by WebView2. Small Go programs do the indexing and searching against a SQLite database.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/architecture-dark.svg">
  <img alt="Architecture: Rust shell, Go helper, indexer and watcher around a SQLite index" src="docs/diagrams/architecture-light.svg">
</picture>

- **Indexer.** Reads each NTFS drive's Master File Table directly. That's far faster than walking folders, but it needs administrator rights, so it runs as its own short-lived program behind a UAC prompt. It skips caches and build folders (such as `node_modules`, `.git`, browser caches and `WinSxS`), plus any folders you exclude.
- **Search helper.** Answers searches against the index. It frees its memory whenever the window is hidden.
- **File watcher.** Windows tells it about each change (`ReadDirectoryChangesW`), so it uses no CPU between changes. It keeps a bookmark in each drive's NTFS change journal (the USN journal), and moves it forward only once every change before it is in the index. At start-up, or after Windows dropped events in a burst, it reads the journal from the bookmark to find exactly what changed, files edited in place included. Reading the journal needs no administrator rights. If there is no bookmark yet, or the journal has wrapped past it, it falls back to checking folder modification times. It also tells the app about new and changed images, so their text is read right away.

## How search works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/search-dark.svg">
  <img alt="Search sequence: type, query, trigram lookup, rank, results" src="docs/diagrams/search-light.svg">
</picture>

1. **Index once.** The indexer reads every NTFS drive's file table and stores each file and folder name in a local SQLite database.
2. **Trigram index.** Names go into an FTS5 trigram full-text index, so any part of a name can be found, not just the start. Several words narrow the search (`invoice 2024`).
3. **No disk scans.** A query only touches the index, never the disk.
4. **Ranking.** Exact names come first, then apps, shortcuts and folders, then other files. Files you open often rise to the top.
5. **Stay current.** The watcher applies changes as they happen, and the change journal fills in any it missed, so the index doesn't need rebuilding.

### Keeping the index current

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/diagrams/indexing-dark.svg">
  <img alt="Index lifecycle: first run, every start, while running" src="docs/diagrams/indexing-light.svg">
</picture>

## Privacy

Everything stays on your computer except web search and AI answers, which only run once you add your own API key or sign in with ChatGPT. See the [privacy policy](PRIVACY.md).

## Performance

Measured on a release build with an index of 213,000 files:

| | Result |
|---|---|
| RAM while in the background | 9–17 MB |
| RAM while searching (with previews) | about 105 MB |
| Alt+S until the window shows | about 30 ms |
| Typing until results show | 120–170 ms, including a deliberate 100 ms pause while you type |
| Full index of a drive (2 million file records) | about 10 seconds |

## License

[GPL-3.0](LICENSE), with the additional terms in [NOTICE](NOTICE). You can use, study, change and share Better Search, but anything you share that is based on it must also be GPL-3.0 with its full source. Forks must keep the credit to Atharv Remeshan, and they can't use the Better Search name or logo, which the license doesn't cover. Releases up to v0.7.0 were MIT and stay MIT.

The bundled provider logos keep their own licenses ([lobe-icons](better-search/src/assets/logos/LOBE-ICONS-LICENSE.txt)); the ChatGPT logo is OpenAI's, used as its Sign in with ChatGPT guidelines allow.
