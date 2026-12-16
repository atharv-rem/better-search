// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { currentMonitor, getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { ArrowSquareOutIcon, CaretDownIcon, CheckIcon, ClockCounterClockwiseIcon, PlusIcon } from "@/lib/phosphor";
import { GearNavIcon, RamNavIcon, XNavIcon } from "@/lib/window-icons";
import { nestedRadius, useShape } from "@/lib/shape-context";
import { GlobalSearchIcon } from "@/components/global-search-icon";
import { TimeIcon } from "@/components/stat-icons";
import { BrowserIcon, DEFAULT_BROWSER, type BrowserOption } from "@/components/browser-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Button } from "@/components/ui/button";
import { SearchBox } from "@/components/search-box";
import { PreviewPanel } from "@/components/preview-panel";
import { trimPreviews } from "@/lib/preview";
import { ROW_ACTIONS, SearchResults, type RowAction } from "@/components/search-results";
import { WebResults } from "@/components/web-results";
import { StreamedReply } from "@/components/streamed-reply";
import { TypeFilter } from "@/components/type-filter";
import { ModePills, SEARCH_MODES, type SearchMode } from "@/components/mode-pills";
import { FALLBACK_BELOW, FALLBACKS, FallbackRows, type Fallback } from "@/components/fallback-rows";
import { ClipboardList, type ClipAction } from "@/components/clipboard-list";
import { SnapHeader, WindowList } from "@/components/snap-picker";
import { useSnap } from "@/hooks/use-snap";
import { countGroups, groupOf, type FileGroup } from "@/lib/file-groups";
import { appsMatching, installedApps, type InstalledApp } from "@/lib/snap";
import { cn } from "@/lib/utils";
import { iconOfName } from "@/lib/file-icons";
import { usePendingUpdate } from "@/lib/update";
import { panelShadow, shortcutPill } from "@/lib/surface-classes";
import { backend, BackendError, type ClipItem, type IndexProgress, type SearchResult } from "@/lib/backend";
import {
  DEFAULT_SETTINGS,
  saveSettings,
  SEARCH_ENGINES,
  useSettings,
  webSearchLabel,
  webSearchUrl,
  type SearchEngineId,
  type Settings,
} from "@/lib/settings";
import { PROVIDERS, providerOf, webSearch, type KeyStatus, type ProviderId, type WebResult } from "@/lib/web-search";
import { ENGINE_LOGOS } from "@/lib/engine-logos";
import { aiProviderOf, askAi, ATTACHABLE, stopAi, type AiProvider, type AiSource } from "@/lib/ai";
import { CHATGPT_USAGE_URL } from "@/lib/chatgpt";

type IndexState =
  | { kind: "checking" }
  | { kind: "needs-permission"; denied: boolean }
  | { kind: "asking" } // UAC prompt is open
  | { kind: "indexing"; progress?: IndexProgress }
  | { kind: "ready" }
  | { kind: "error"; message: string };

/** A web search with the user's search provider, for the query it was for. */
type WebState =
  | { kind: "idle" }
  | { kind: "loading"; query: string }
  | { kind: "done"; query: string; results: WebResult[] }
  | { kind: "error"; query: string; message: string };

/** An answer from the user's AI, for the question it was for. `id` tells
 *  asking the same question again from the first time. */
type AiState = {
  id: number;
  question: string;
  /** "reading": the web, or waiting for the first word. */
  phase: "reading" | "streaming" | "done" | "error";
  answer: string;
  sources: AiSource[];
  /** The paths of the files sent with the question. */
  files: string[];
  /** Why there's no answer, for "error". */
  message?: string;
};

const SEARCH_DEBOUNCE_MS = 100;
// How many clips the Clipboard list shows at first, and adds each time it's
// scrolled near the end: drawing every row at once took tens of MB.
const CLIP_PAGE = 25;

/** The name a path ends in, as a file chip shows it. */
const fileNameOf = (path: string) => path.split(/[\\/]/).pop() || path;

const sameFiles = (a: string[], b: string[]) => a.length === b.length && a.every((f, i) => f === b[i]);

/** Recent searches listed: file searches under the empty search box, web
 *  searches under the web-search row while nothing is typed in Web. */
const RECENT_SHOWN = 5;

/** The Start menu apps that match `query` above the files, the files'
 *  shortcuts to those same apps left out. The index only has apps that have
 *  a shortcut file; Store apps (Calculator, Settings) have none. */
function withApps(files: SearchResult[], apps: InstalledApp[], query: string, limit: number): SearchResult[] {
  const matched = appsMatching(apps, query);
  if (!matched.length) return files;
  const names = new Set(matched.map((a) => a.name.toLowerCase()));
  const isListedApp = (f: SearchResult) => /\.lnk$/i.test(f.name) && names.has(f.name.slice(0, -4).toLowerCase());
  const listed = matched.map(
    (app, i): SearchResult => ({
      id: -1 - i, // not in the index
      name: app.name,
      path: `shell:AppsFolder\\${app.id}`,
      type: "app",
      size: 0,
      modified_at: 0,
      open_count: 0,
      app_id: app.id,
    })
  );
  return [...listed, ...files.filter((f) => !isListedApp(f))].slice(0, limit);
}

/** An AI provider's logo, on the same white tile as the web results ones. */
function AiBadge({ provider }: { provider: AiProvider }) {
  return (
    <span
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-[4px]",
        "darkTile" in provider ? "bg-black ring-1 ring-white/15" : "bg-white"
      )}
    >
      <img src={provider.logo} alt="" className="size-3 object-contain" draggable={false} />
    </span>
  );
}

/** A search engine's or provider's logo, on the same white tile as the web
 *  results ones. */
/** An attached file's type icon, as its row in the results shows it. */
function AttachedIcon({ name }: { name: string }) {
  const { Icon, color } = iconOfName(name);
  return <Icon size={12} weight="duotone" color={color} className="shrink-0" />;
}

function LogoTile({ src }: { src: string }) {
  return (
    <span className="grid size-4 shrink-0 place-items-center rounded-[4px] bg-white">
      <img src={src} alt="" className="size-3 object-contain" draggable={false} />
    </span>
  );
}

/** What came of the newest content search, for the query it was for. */
type ContentState = { query: string; kind: "done" | "off" | "failed" };

/** "=3*2+4" and "3*2+4=" are calculations; null for anything else. */
function calcQueryOf(query: string) {
  if (query.startsWith("=")) return query.slice(1).trim();
  if (query.trimEnd().endsWith("=")) return query.trimEnd().slice(0, -1).trim();
  return null;
}

/** Top-level domains a bare "name.tld" opens as a website for. Only common
 *  ones that aren't also file extensions: "app.py" and "main.rs" are files. */
const URL_TLDS = new Set(
  "com org net io dev app ai co edu gov me in uk us ca de fr jp au xyz tech info so gg tv ly fm to cc site online store blog news page".split(" ")
);

/** The address to open for a typed URL ("github.com/x", "https://…",
 *  "localhost:3000"); null for anything else. */
function urlOf(query: string) {
  const q = query.trim();
  if (!q || /\s/.test(q)) return null;
  if (/^https?:\/\/[^/]/i.test(q)) return q;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3})(:\d+)?([/?#]|$)/i.test(q)) return `http://${q}`;
  const host = /^((?:[a-z0-9-]+\.)+([a-z]{2,}))(:\d+)?([/?#]|$)/i.exec(q);
  if (!host) return null;
  if (!/^www\./i.test(host[1]) && !URL_TLDS.has(host[2].toLowerCase())) return null;
  return `https://${q}`;
}

/** Recent web searches are kept as "/cats", which marks them apart from the
 *  file searches in the one list. */
const RECENT_WEB_PREFIX = "/";

/** Every icon in the web-search row and its browser menu, in pixels. */
const ROW_ICON_SIZE = 16;

/** How much of the web-search menu the frame's bottom padding already holds
 *  (its p-1, border and 4px offset), so the window grows by only the rest. */
const BROWSER_MENU_OVERLAP = 14;

/** The web-search row (p-3 around a 16px line), above a provider's results. */
const WEB_ROW_HEIGHT = 40;

function searchWeb(web: Settings["web"], text: string, browser: string) {
  return invoke("open_url", { url: webSearchUrl(web, text), browser }).then(() => hideWindow());
}

/** The search-time and memory pills just above the bar: same padding, same
 *  height. */
const statPill = "flex h-5 items-center gap-1 rounded-md bg-black/(--bar-alpha) px-2";
const statPillShadow = "0 0 0 1px rgb(255 255 255 / 0.1)";

/** The square preview above the bar, in CSS pixels. Fixed, so moving between
 *  results never resizes the window. */
const PREVIEW_SIZE = 112;

// The layout around the bar, in CSS pixels, for centring it all on screen.
/** From the top of the row above the bar (the preview, with the stat pills at
 *  its bottom right) to the bar, including the 8px gap below the row. */
const ABOVE_BAR = PREVIEW_SIZE + 8;
/** The bar with one line typed. */
const BAR_HEIGHT = 72;
/** From the bar's bottom to the results list's top: the mode pills row
 *  (mt-[7px]), the type filter row (mt-1.5), each p-0.5 around 22px pills,
 *  and the panel's mt-[7px]: an even 8px between their visible edges. */
const BAR_TO_RESULTS = 33 + 32 + 7;
/** A result row (search-results.tsx h-9) and the list's p-1.5 top and bottom. */
const RESULT_ROW = 36;
const RESULTS_PADDING = 12;
/** Space kept clear of the screen's top and bottom edges. */
const SCREEN_MARGIN = 24;

/** Rows the results list shows before it scrolls. */
const RESULT_ROWS = 6;

/** The results list's height limit: RESULT_ROWS rows, or fewer whole rows if
 *  the screen (`screenHeight`, see `useScreenHeight`) can't fit them, so the
 *  last one is never cut in half. */
function resultsMaxHeight(screenHeight: number) {
  const room = screenHeight - 2 * SCREEN_MARGIN - ABOVE_BAR - BAR_HEIGHT - BAR_TO_RESULTS;
  const rows = Math.min(RESULT_ROWS, Math.floor((room - RESULTS_PADDING) / RESULT_ROW));
  return Math.max(3, rows) * RESULT_ROW + RESULTS_PADDING;
}

/** Where the bar's top sits on screen: wherever centres everything at its
 *  fullest (pills, preview, bar, filters and a full results list) between
 *  the top of the screen and the taskbar. lib.rs `place_search` puts it
 *  there, so it stays put as results come and go. */
function barScreenTop(screenHeight: number) {
  const block = ABOVE_BAR + BAR_HEIGHT + BAR_TO_RESULTS + resultsMaxHeight(screenHeight);
  return Math.max(SCREEN_MARGIN, (screenHeight - block) / 2) + ABOVE_BAR;
}

/** The height of the screen the window is on, without the taskbar, in the
 *  page's CSS pixels. `screen.availHeight` would do but for the interface
 *  size: WebView2 doesn't scale it by the zoom, so it's read from the monitor
 *  and measured again with `measure` when the zoom or the monitor changes, or
 *  given in physical pixels with `setPhysical` when Rust already knows it. */
function useScreenHeight() {
  const [height, setHeight] = useState(screen.availHeight);
  const setPhysical = useCallback((physical: number) => setHeight(physical / window.devicePixelRatio), []);
  const measure = useCallback(() => {
    currentMonitor()
      .then((m) => m && setPhysical(m.workArea.size.height))
      .catch(() => {});
  }, [setPhysical]);
  useEffect(measure, [measure]);
  return [height, measure, setPhysical] as const;
}

/** What Rust sends with every show, and gives once when the page loads
 *  (lib.rs `ShownState`). */
interface ShownState {
  /** Newest first. */
  recent: string[];
  browsers: BrowserOption[];
  pending_update: string | null;
  /** The monitor's height without the taskbar, in physical pixels; null when
   *  the page should measure it. */
  work_height: number | null;
  /** Searching files (Alt+S), or snapping windows into a layout (Alt+W). */
  mode: "search" | "snap";
}

/** Physical pixels the preview's thumbnails are fitted within. Twice the
 *  preview, as the thumbnail is cropped to fill the square. */
function previewThumbSize() {
  return Math.min(1024, Math.round(PREVIEW_SIZE * 2 * window.devicePixelRatio));
}

function hideWindow() {
  return invoke("hide_window").catch(() => getCurrentWindow().hide());
}

/** App memory (shell, webview and backend), refreshed while the window is
 *  shown. Null on every show until the first fresh reading: the number from
 *  before the window was hidden is stale (the webview was trimmed and resumed
 *  since). Stops while hidden: each reading wakes the suspended webview and
 *  the backend, which brings back the memory that hiding trimmed. */
function useMemoryUsage(shownAt: number, hidden: boolean) {
  const [mb, setMb] = useState<number | null>(null);
  useEffect(() => {
    // Cleared on show, not on hide: the placeholder pulses, and a hidden page
    // that isn't suspended (`tauri dev` never suspends it) would draw that
    // animation the whole time it's hidden.
    if (hidden) return;
    setMb(null);
    const poll = () =>
      invoke<number>("memory_usage")
        // A failed reading (0) keeps the last value rather than blanking it.
        .then((bytes) => bytes > 0 && setMb(Math.round(bytes / 1048576)))
        .catch(() => {});
    let timer: ReturnType<typeof setInterval>;
    // Let the resumed webview settle before the first reading.
    const first = setTimeout(() => {
      poll();
      timer = setInterval(poll, 3000);
    }, 1200);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [shownAt, hidden]);
  return mb;
}

// The search bar's padding (p-[5px] below): what sits inside it is this far from its edge.
const BAR_INSET = 5;

function App() {
  const shape = useShape();
  const [shownAt, setShownAt] = useState(0); // bumps on every Alt+S
  const [hidden, setHidden] = useState(false);
  const memoryMb = useMemoryUsage(shownAt, hidden);
  // Null until the page has its first; refreshed on every show.
  const [shown, setShown] = useState<ShownState | null>(null);
  const pendingUpdate = usePendingUpdate(shown?.pending_update ?? null);
  // Snap mode has its own query (it filters the open windows), so the file
  // search's is still there when Alt+S switches back.
  const snapMode = shown?.mode === "snap";
  const snap = useSnap(snapMode, shownAt);
  const [searchMs, setSearchMs] = useState<number | null>(null);
  const [query, setQuery] = useState("");
  // What the bar searches, chosen with the pills under it (or Tab).
  const [mode, setMode] = useState<SearchMode>("files");
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [results, setResults] = useState<SearchResult[]>([]);
  // The query `results` came from; until the newest one's are in, the
  // fallback rows wait rather than judge it by the last query's.
  const [resultsFor, setResultsFor] = useState<string | null>(null);
  const [typeFilter, setTypeFilter] = useState<FileGroup | null>(null);
  // Set when the window comes back; the next new query drops the type filter.
  const reshown = useRef(false);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [index, setIndex] = useState<IndexState>({ kind: "checking" });
  const settings = useSettings() ?? DEFAULT_SETTINGS;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const queryRef = useRef(query);
  queryRef.current = query;
  // Newest first; as of the last show (the settings page may have cleared
  // them), plus what this page has added since.
  const [recent, setRecent] = useState<string[]>([]);
  useEffect(() => setRecent(shown?.recent ?? []), [shown]);

  /** Keeps `text` as a recent search, a web one if `web`: called once
   *  something came of it. */
  const remember = useCallback((text: string, web = false) => {
    let t = text.trim();
    if (!t || !settingsRef.current.search.remember_recent) return;
    if (web) t = RECENT_WEB_PREFIX + t;
    // Would read back as a web search.
    else if (t.startsWith(RECENT_WEB_PREFIX)) return;
    setRecent((r) => [t, ...r.filter((q) => q !== t)]);
    invoke("add_recent_search", { query: t }).catch(() => {});
  }, []);
  const { max_results: maxResults, enter_reveals: enterReveals, show_preview: showPreview } = settings.search;
  const browsers = useMemo(() => [DEFAULT_BROWSER, ...(shown?.browsers ?? [])], [shown]);
  // Local too, so Tab can cycle faster than the save comes back.
  const [savedBrowser, setSavedBrowser] = useState(settings.web.browser);
  useEffect(() => setSavedBrowser(settings.web.browser), [settings.web.browser]);
  const [browserMenuOpen, setBrowserMenuOpen] = useState(false);
  // A browser that has since been uninstalled falls back to the default.
  const browser = browsers.find((b) => b.id === savedBrowser) ?? DEFAULT_BROWSER;
  const searchRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const [screenHeight, measureScreen, setScreenHeight] = useScreenHeight();
  const screenHeightRef = useRef(screenHeight);
  screenHeightRef.current = screenHeight;
  const fitRef = useRef<(recenter?: boolean) => void>(() => {});
  const searchSeq = useRef(0);
  const indexRef = useRef(index);
  indexRef.current = index;

  const ready = index.kind === "ready";
  const webQuery = mode === "web" ? query.trim() : null;
  // Off hides image results; their text stays until deleted in settings.
  const imagesOn = settings.images.enabled;
  const contentQuery = mode === "inside" ? query.trim() : null;
  const aiQuery = mode === "ai" ? query.trim() : null;
  const calcQuery = mode === "files" ? calcQueryOf(query) : null;
  // A typed URL opens the site instead of searching files or the web for it.
  const urlQuery = webQuery !== null ? urlOf(webQuery) : mode === "files" && calcQuery === null ? urlOf(query) : null;
  const [contentState, setContentState] = useState<ContentState | null>(null);
  // The clipboard history (the Clipboard pill): what was copied, searched as
  // you type, newest first with pinned clips above.
  const clipMode = mode === "clipboard";
  const clipboardOn = settings.clipboard.enabled;
  const [clips, setClips] = useState<ClipItem[]>([]);
  // The query `clips` came from; null until the first list is in.
  const [clipsFor, setClipsFor] = useState<string | null>(null);
  const [clipActive, setClipActive] = useState<number | null>(null);
  // Whether there's more history past what's listed: it's listed CLIP_PAGE
  // clips at a time, the next page asked for on scrolling near the end.
  const [clipsMore, setClipsMore] = useState(false);
  const clipsLoadingMore = useRef(false);
  const [clipEditing, setClipEditing] = useState<number | null>(null);
  const [clipError, setClipError] = useState<{ id: number; message: string } | null>(null);
  const clipSeq = useRef(0);
  const contentShown = contentQuery && contentState?.query === contentQuery ? contentState.kind : null;
  const switchMode = (m: SearchMode) => {
    setMode(m);
    searchRef.current?.querySelector("textarea")?.focus();
  };
  const rememberRecent = settings.search.remember_recent;
  const recentFiles = useMemo(() => recent.filter((q) => !q.startsWith(RECENT_WEB_PREFIX)).slice(0, RECENT_SHOWN), [recent]);
  const recentWeb = useMemo(() => recent.filter((q) => q.startsWith(RECENT_WEB_PREFIX)).slice(0, RECENT_SHOWN), [recent]);
  // Listed while nothing is typed in Web; ArrowDown moves into the list.
  const showRecentWeb = rememberRecent && webQuery === "" && recentWeb.length > 0;
  const [recentWebActive, setRecentWebActive] = useState<number | null>(null);
  useEffect(() => {
    if (!showRecentWeb) setRecentWebActive(null);
  }, [showRecentWeb]);
  // File searches are listed the same way, in a panel under the empty box.
  const showRecentFiles = ready && rememberRecent && mode === "files" && query === "" && recentFiles.length > 0;
  const [recentFilesActive, setRecentFilesActive] = useState<number | null>(null);
  useEffect(() => {
    if (!showRecentFiles) setRecentFilesActive(null);
  }, [showRecentFiles]);
  // With a provider, web searches show their results here; without, they open
  // in the browser.
  // Local too, so the arrows can step through providers faster than the save
  // comes back (as the browser is).
  const [savedProvider, setSavedProvider] = useState(settings.web.provider);
  useEffect(() => setSavedProvider(settings.web.provider), [settings.web.provider]);
  const provider = providerOf(savedProvider);
  // The providers with a key saved, offered in the web-search menu. Asked
  // again on each show and each time the menu opens, as keys are added in
  // settings while this window stays loaded.
  const [keyedProviders, setKeyedProviders] = useState<ProviderId[]>([]);
  const loadKeyedProviders = useCallback(() => {
    invoke<KeyStatus[]>("api_keys")
      .then((keys) => setKeyedProviders(PROVIDERS.filter((p) => keys.some((k) => k.provider === p.id && k.hint)).map((p) => p.id)))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (shownAt) loadKeyedProviders();
  }, [shownAt, loadKeyedProviders]);
  // The open menu's full height, for the room the window makes under the bar
  // for it: it lists browsers and, for a web search, engines and providers.
  const [menuHeight, setMenuHeight] = useState(0);
  useEffect(() => {
    if (!browserMenuOpen) return;
    const frame = requestAnimationFrame(() => {
      const menu = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-content"]');
      // Less the gap the row under the bar already gives it.
      if (menu) setMenuHeight(Math.max(0, menu.scrollHeight - BROWSER_MENU_OVERLAP));
    });
    return () => cancelAnimationFrame(frame);
  }, [browserMenuOpen, keyedProviders]);
  const [webState, setWebState] = useState<WebState>({ kind: "idle" });
  const [webActive, setWebActive] = useState<number | null>(null);
  const webSeq = useRef(0);
  // Questions to the AI are asked on Enter, like provider web searches; the
  // answer streams in under the bar.
  const aiProvider = aiProviderOf(settings.ai.provider);
  const aiModel = aiProvider ? (settings.ai.models[aiProvider.id] ?? "") : "";
  const [aiState, setAiState] = useState<AiState | null>(null);
  const aiSeq = useRef(0);
  // Files go with questions to ChatGPT (Sign in with ChatGPT) only: inside
  // the request, as the plan's route has no upload API (attachments.rs).
  const canAttach = aiProvider?.id === "chatgpt";
  const [attached, setAttached] = useState<string[]>([]);
  const sentFiles = canAttach ? attached : [];
  // While the file picker is open: the window losing focus to it stays up.
  const picking = useRef(false);
  // Typing on (or changing the files) hides the answer; an unfinished one
  // stops, as it costs.
  const aiCurrent = (s: AiState) => s.question === aiQuery && sameFiles(s.files, sentFiles);
  const aiShown = aiState && aiCurrent(aiState) ? aiState : null;
  useEffect(() => {
    if (aiState && !aiShown && (aiState.phase === "reading" || aiState.phase === "streaming")) {
      aiSeq.current++;
      stopAi();
      setAiState(null);
    }
  }, [aiState, aiShown]);
  // The answer to the "=" calculation, shown after the text; for the
  // expression it was for, so typing on hides a stale one.
  const [calc, setCalc] = useState<{ expr: string; answer: string } | null>(null);
  const calcSeq = useRef(0);
  const calcAnswer = calc && calc.expr === calcQuery ? calc.answer : null;
  // Results are for the query they were searched with; typing on hides them.
  const webShown = provider && webState.kind !== "idle" && webState.query === webQuery ? webState : null;
  const webResults = webShown?.kind === "done" ? webShown.results : [];

  const groups = useMemo(() => countGroups(results), [results]);
  // A new search may have no results of the chosen type: show everything then.
  const activeFilter = typeFilter && groups.some((g) => g.id === typeFilter) ? typeFilter : null;
  const visible = useMemo(
    () => (activeFilter ? results.filter((r) => groupOf(r) === activeFilter) : results),
    [results, activeFilter]
  );
  // A file search that finds little offers to ask the AI or search the web
  // instead, in rows under the results: the arrows go on into them.
  const fallbackText = query.trim();
  const showFallbacks =
    ready &&
    mode === "files" &&
    calcQuery === null &&
    urlQuery === null &&
    fallbackText !== "" &&
    resultsFor === query &&
    results.length < FALLBACK_BELOW;
  const rowCount = visible.length + (showFallbacks ? FALLBACKS.length : 0);
  const fallbackActive =
    showFallbacks && activeIndex !== null && activeIndex >= visible.length ? activeIndex - visible.length : null;
  // The active row's rename and delete buttons: which one ArrowRight has
  // moved onto (an index into ROW_ACTIONS), the result being renamed in its
  // row (always the active one: being on Rename is editing the name), and
  // why the last rename or delete failed.
  const [rowAction, setRowAction] = useState<number | null>(null);
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const renamingIdRef = useRef(renamingId);
  renamingIdRef.current = renamingId;
  const [rowError, setRowError] = useState<{ id: number; message: string } | null>(null);
  useEffect(() => {
    setRowAction(null);
    setRowError(null);
    // Another row now: its buttons would act on that row, not the one being
    // renamed. The name box goes, and typing goes back to the search box.
    if (renamingIdRef.current !== null) {
      setRenamingId(null);
      focusSearchBox();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex, visible]);

  // Fit the window to the preview, search box and results as they change.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const fit = (recenter = false) => {
      // In physical pixels: Windows text scaling and the interface size
      // setting zoom the page, so CSS pixels aren't the window's logical ones.
      const { width, height, top } = frame.getBoundingClientRect();
      const barTop = (searchRef.current?.getBoundingClientRect().top ?? top) - top;
      const ratio = window.devicePixelRatio;
      invoke("resize_window", {
        width: Math.ceil(width * ratio),
        height: Math.ceil(height * ratio),
        // Rust keeps the bar in place, so the preview grows the window upwards.
        barTop: Math.round(barTop * ratio),
        barScreenTop: Math.round(barScreenTop(screenHeightRef.current) * ratio),
        recenter,
      }).catch(() => {});
    };
    fitRef.current = fit;
    const observer = new ResizeObserver(() => fit());
    observer.observe(frame);
    // A zoom leaves the page's CSS size as it was, so the observer misses it:
    // watch the pixel ratio too, re-armed for each new ratio. The screen's
    // height in CSS pixels changes with it, which recentres (below).
    let ratioQuery: MediaQueryList | null = null;
    const watchRatio = () => {
      ratioQuery = matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      ratioQuery.addEventListener("change", onRatio);
    };
    const onRatio = () => {
      ratioQuery?.removeEventListener("change", onRatio);
      watchRatio();
      fit();
      measureScreen();
    };
    watchRatio();
    return () => {
      observer.disconnect();
      ratioQuery?.removeEventListener("change", onRatio);
    };
  }, [measureScreen]);

  // The centred spot moves with the screen's height: put the bar there now.
  useEffect(() => fitRef.current(true), [screenHeight]);

  // The interface size setting, as the webview's zoom; the effect above refits.
  const uiScale = settings.ui_scale;
  useEffect(() => {
    getCurrentWebview().setZoom(uiScale).catch(() => {});
  }, [uiScale]);

  // The search bar opacity setting: the bar, pills and panels are black at
  // this alpha (bg-black/(--bar-alpha)), the desktop showing through.
  const barOpacity = settings.bar_opacity;
  useEffect(() => {
    document.documentElement.style.setProperty("--bar-alpha", `${Math.round(barOpacity * 100)}%`);
  }, [barOpacity]);

  // Clicking another app closes the search, as nothing covers the screen
  // any more. Not while the UAC prompt (which takes focus) is open. Only
  // blur is handled: a new window opens already focused and never reports
  // gaining focus. A blur can arrive late: the page is suspended while hidden
  // and only handles it after the next Alt+S has shown the window again, so
  // check the window really is unfocused before hiding it.
  //
  // While files can be dropped here (ChatGPT answers), a press in another app
  // may be the start of dragging one in from Explorer: the window stays up
  // until the button is let go, and stays open if files were dropped.
  useEffect(() => {
    const win = getCurrentWindow();
    const unlisten = win.onFocusChanged(async ({ payload: focused }) => {
      if (focused || indexRef.current.kind === "asking" || picking.current) return;
      try {
        if (await win.isFocused()) return;
        if (onDropRef.current) {
          const blurredAt = Date.now();
          const held = () => invoke<boolean>("primary_button_down").catch(() => false);
          while (await held()) await new Promise((r) => setTimeout(r, 50));
          // The drop arrives just after the button comes up.
          await new Promise((r) => setTimeout(r, 150));
          if (droppedAt.current > blurredAt) return;
          if (await win.isFocused()) return;
        }
        await hideWindow();
      } catch {
        // The window is gone.
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Window shown (Alt+S): focus the search bar and ask the backend whether
  // the index exists yet. Rust sends "search-shown" on every
  // show; focus events alone miss it when the webview still counts as focused.
  useEffect(() => {
    const focusSearch = () => searchRef.current?.querySelector("textarea")?.focus();
    focusSearch();
    // When the window is destroyed on close, each Alt+S loads a fresh page
    // that missed "search-shown": the page loading *is* the window showing.
    setShownAt(Date.now());
    invoke<ShownState>("search_state")
      .then(setShown)
      .catch(() => {});

    const unlistenShown = listen<ShownState>("search-shown", ({ payload }) => {
      focusSearch();
      setShown(payload);
      // Opened on the monitor the mouse is on, which may be another one.
      if (payload.work_height) setScreenHeight(payload.work_height);
      else measureScreen();
      // A hidden window comes back with the last query: select it so typing
      // starts a new search, or clear it if the settings say so.
      if (settingsRef.current.search.clear_on_close) {
        setQuery("");
        setMode("files");
        setAttached([]);
        setAttachNote(null);
      }
      else searchRef.current?.querySelector("textarea")?.select();
      // The type filter goes with that search: typing a new one shows all.
      reshown.current = true;
      setHidden(false);
      setShownAt(Date.now());
    });
    const unlistenHidden = listen("search-hidden", () => {
      trimPreviews();
      setHidden(true);
    });
    const unlistenFocus = getCurrentWindow().onFocusChanged(({ payload: focused }) => {
      if (focused) focusSearch();
    });
    // Loaded and listening: the hidden window may now be suspended.
    unlistenShown.then(() => invoke("search_ready")).catch(() => {});

    return () => {
      unlistenShown.then((fn) => fn());
      unlistenHidden.then((fn) => fn());
      unlistenFocus.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (!shownAt) return;
    backend
      .status()
      .then((s) => {
        setIndex((prev) => {
          if (prev.kind === "asking") return prev;
          if (s.indexing) return prev.kind === "indexing" ? prev : { kind: "indexing" };
          if (s.indexed_at === 0) return { kind: "needs-permission", denied: prev.kind === "needs-permission" && prev.denied };
          return { kind: "ready" };
        });
      })
      .catch(() => {}); // backend exited; Rust restarts it on the next show
  }, [shownAt]);

  useEffect(
    () =>
      backend.onEvent((e) => {
        if (e.type === "index_progress") setIndex({ kind: "indexing", progress: e.progress });
        else if (e.type === "index_done") setIndex({ kind: "ready" });
        else setIndex({ kind: "error", message: e.error });
      }),
    []
  );

  // Search as you type, once typing pauses for SEARCH_DEBOUNCE_MS. Only the
  // newest request's answer is shown.
  // The Start menu's apps, listed with the files. Read again on each show, as
  // apps get installed and removed.
  const apps = useRef<InstalledApp[]>([]);
  useEffect(() => {
    if (!shownAt) return;
    installedApps()
      .then((a) => (apps.current = a))
      .catch(() => {});
  }, [shownAt]);

  useEffect(() => {
    if (reshown.current) {
      reshown.current = false;
      setTypeFilter(null);
    }
  }, [query]);

  useEffect(() => {
    const seq = ++searchSeq.current;
    const inside = mode === "inside" ? query.trim() : null;
    const other = mode === "web" || mode === "ai" || mode === "clipboard" || calcQueryOf(query) !== null || urlOf(query) !== null;
    // Inside files doesn't need the app's own index: Windows Search answers it.
    if ((!ready && inside === null) || !query.trim() || (inside === null && other)) {
      setSearchMs(null);
      setResults([]);
      setActiveIndex(null);
      return;
    }
    const timer = setTimeout(() => {
      const started = performance.now();
      // Inside files: Windows Search's matches, without the Start menu's apps.
      const search =
        inside === null
          ? backend.search(query, maxResults).then((found) => withApps(found, apps.current, query, maxResults))
          : backend.searchContent(inside, maxResults, imagesOn);
      search
        .then((r) => {
          if (seq !== searchSeq.current) return;
          setSearchMs(Math.max(1, Math.round(performance.now() - started)));
          setResults(r);
          setResultsFor(query);
          // A file search with nothing found highlights its first fallback row.
          setActiveIndex(r.length || inside === null ? 0 : null);
          if (inside !== null) setContentState({ query: inside, kind: "done" });
        })
        .catch((err) => {
          if (seq !== searchSeq.current || inside === null) return;
          if (err instanceof BackendError && err.code === "superseded") return;
          setResults([]);
          setActiveIndex(null);
          const off = err instanceof BackendError && err.code === "no_windows_search";
          if (!off) console.error("Content search failed:", err);
          setContentState({ query: inside, kind: off ? "off" : "failed" });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query, mode, ready, shownAt, maxResults, imagesOn]);

  // Calculate as you type, without the search's pause: the backend gives up
  // on anything that takes over 100 ms. Only the newest answer is shown.
  useEffect(() => {
    if (!calcQuery) return;
    const seq = ++calcSeq.current;
    invoke<string | null>("calculate", { expr: calcQuery })
      .then((answer) => {
        if (seq !== calcSeq.current) return;
        setCalc(answer === null ? null : { expr: calcQuery, answer });
      })
      .catch(() => {});
  }, [calcQuery]);

  /** Lists the first `limit` clips of the history for the box's text, and
   *  highlights the one `active` picks from them (by default `keep`, if
   *  it's still listed after pinning moved it, else the first). */
  const loadClips = useCallback(
    (text: string, keep?: number, limit = CLIP_PAGE, active?: (found: ClipItem[]) => number | null) => {
      const seq = ++clipSeq.current;
      const started = performance.now();
      return backend
        .clips(text.trim(), limit)
        .then((found) => {
          if (seq !== clipSeq.current) return;
          setSearchMs(Math.max(1, Math.round(performance.now() - started)));
          setClips(found);
          setClipsFor(text);
          setClipsMore(found.length >= limit);
          const at = keep === undefined ? -1 : found.findIndex((c) => c.id === keep);
          setClipActive(active ? active(found) : at >= 0 ? at : found.length ? 0 : null);
        })
        .catch((err) => {
          if (seq !== clipSeq.current) return;
          console.error("Couldn't list the clipboard history:", err);
          setClips([]);
          setClipsFor(text);
          setClipsMore(false);
          setClipActive(null);
        })
        .finally(() => {
          if (seq === clipSeq.current) clipsLoadingMore.current = false;
        });
    },
    []
  );

  /** The next page of the history, the list kept as it is above it; `next`
   *  highlights the first new clip (ArrowDown off the end). */
  const loadMoreClips = (next = false) => {
    if (!clipsMore || clipsLoadingMore.current) return;
    clipsLoadingMore.current = true;
    const shown = clips.length;
    const activeId = clipActive === null ? null : clips[clipActive]?.id;
    loadClips(queryRef.current, undefined, shown + CLIP_PAGE, (found) => {
      if (next) return found.length > shown ? shown : found.length ? found.length - 1 : null;
      const at = activeId === null ? -1 : found.findIndex((c) => c.id === activeId);
      return at >= 0 ? at : null;
    });
  };

  // Searched as you type, and again on every show: things were copied since.
  useEffect(() => {
    setClipEditing(null);
    setClipError(null);
    if (!clipMode || !clipboardOn || !shownAt) {
      clipSeq.current++;
      clipsLoadingMore.current = false;
      setClips([]);
      setClipsFor(null);
      setClipsMore(false);
      setClipActive(null);
      return;
    }
    const timer = setTimeout(() => loadClips(query), query.trim() ? SEARCH_DEBOUNCE_MS : 0);
    return () => clearTimeout(timer);
  }, [clipMode, clipboardOn, query, shownAt, loadClips]);

  /** Enter (or a click) on a clip: back on the clipboard and pasted into the
   *  app that was in front; Ctrl+C (or Ctrl+click) only copies it. Rust hides
   *  the window. */
  const pickClip = (clip: ClipItem, copyOnly: boolean) => {
    invoke("clipboard_paste", { id: clip.id, paste: !copyOnly }).catch((err) => setClipError({ id: clip.id, message: String(err) }));
  };

  const runClipAction = (clip: ClipItem, action: ClipAction) => {
    setClipError(null);
    const failed = (err: unknown) => setClipError({ id: clip.id, message: err instanceof Error ? err.message : String(err) });
    if (action === "keywords") {
      setClipEditing(clip.id);
    } else if (action === "pin") {
      backend
        .pinClip(clip.id, !clip.pinned)
        .then(() => loadClips(queryRef.current, clip.id, Math.max(CLIP_PAGE, clips.length)))
        .catch(failed);
    } else {
      backend
        .deleteClip(clip.id)
        .then(() => {
          const left = clips.length - 1;
          setClips((cs) => cs.filter((c) => c.id !== clip.id));
          // The row below moves up into its place; the last one's is above.
          setClipActive((i) => (i === null || left === 0 ? null : Math.min(i, left - 1)));
        })
        .catch(failed);
    }
  };

  const submitClipKeywords = (clip: ClipItem, keywords: string) => {
    setClipEditing(null);
    focusSearchBox();
    if (keywords === clip.keywords) return;
    backend
      .setClipKeywords(clip.id, keywords)
      .then(() => setClips((cs) => cs.map((c) => (c.id === clip.id ? { ...c, keywords: keywords.split(/\s+/).filter(Boolean).join(" ") } : c))))
      .catch((err) => setClipError({ id: clip.id, message: String(err) }));
  };

  const cancelClipKeywords = () => {
    setClipEditing(null);
    focusSearchBox();
  };

  const turnOnClipboard = () => {
    const s = settingsRef.current;
    saveSettings({ ...s, clipboard: { ...s.clipboard, enabled: true } }).catch((err) =>
      console.error("Failed to turn on the clipboard history:", err)
    );
    focusSearchBox();
  };

  /** Enter on a calculation: copies the answer and gets out of the way. */
  const copyAnswer = () => {
    if (calcAnswer === null) return;
    remember(query);
    navigator.clipboard
      .writeText(calcAnswer)
      .then(() => hideWindow())
      .catch((err) => console.error("Failed to copy:", err));
  };

  // Windows can take a while to come back from opening a file (a shortcut
  // that shows a dialog first), and the window is up until it does: one
  // open at a time, so more Enters don't open it again.
  const opening = useRef(false);
  const openResult = useCallback(async (r: SearchResult, reveal: boolean) => {
    if (opening.current) return;
    opening.current = true;
    // Only file searches come back from the recent list.
    if (modeRef.current === "files") remember(queryRef.current);
    try {
      if (r.type === "app") {
        // Not a file: nothing to reveal, and nothing in the index to rank.
        await invoke("open_app", { id: r.app_id });
      } else {
        // Recorded for ranking without waiting: hiding only trims the
        // backend, which still answers it.
        backend.markOpened(r.id).catch(() => {});
        await invoke("open_result", { path: r.path, reveal });
      }
    } catch (err) {
      console.error("Failed to open:", err);
      return;
    } finally {
      opening.current = false;
    }
    await hideWindow();
  }, [remember]);

  const focusSearchBox = () => searchRef.current?.querySelector("textarea")?.focus();

  /** Onto the Rename button, which turns the row's name into a box to type
   *  the new one in. */
  const startRename = (r: SearchResult) => {
    setRowError(null);
    setRenamingId(r.id);
    setRowAction(ROW_ACTIONS.indexOf("rename"));
  };

  /** The name box lost focus (a click elsewhere, the window hidden): leaves
   *  the name as it was. */
  const cancelRename = () => {
    setRenamingId(null);
    setRowError(null);
    setRowAction((a) => (a === ROW_ACTIONS.indexOf("rename") ? null : a));
  };

  /** Out of the name box by the keyboard, without renaming: back onto the row
   *  (ArrowLeft, Escape) or on to the Delete button (ArrowRight). */
  const leaveRename = (to: "row" | "delete") => {
    // First: the box's blur cancels the rename, and what's set after wins.
    focusSearchBox();
    setRenamingId(null);
    setRowError(null);
    setRowAction(to === "delete" ? ROW_ACTIONS.indexOf("delete") : null);
  };

  const renaming = useRef(false);
  const submitRename = async (r: SearchResult, name: string) => {
    if (renaming.current) return;
    if (name === r.name) {
      leaveRename("row");
      return;
    }
    renaming.current = true;
    try {
      const path = await invoke<string>("rename_result", { path: r.path, name });
      // Straight into the index, so the next search has it; the watcher
      // catches it anyway if this fails. Id 0: a content result the index
      // doesn't have.
      if (r.id) backend.renamed(r.id, name).catch((err) => console.error("Couldn't update the index:", err));
      setResults((rs) => rs.map((x) => (x.id === r.id ? { ...x, name, path } : x)));
      focusSearchBox();
      setRenamingId(null);
      setRowAction(null);
    } catch (err) {
      setRowError({ id: r.id, message: String(err) });
    } finally {
      renaming.current = false;
    }
  };

  const deleting = useRef(false);
  const deleteResult = async (r: SearchResult) => {
    if (deleting.current) return;
    deleting.current = true;
    try {
      await invoke("delete_result", { path: r.path });
      if (r.id) backend.deleted(r.id).catch((err) => console.error("Couldn't update the index:", err));
      const left = visible.length - 1;
      setResults((rs) => rs.filter((x) => x.id !== r.id));
      // The row below moves up into its place; the last one's is above.
      setActiveIndex((i) => (i === null || left === 0 ? null : Math.min(i, left - 1)));
    } catch (err) {
      setRowError({ id: r.id, message: String(err) });
    } finally {
      deleting.current = false;
    }
  };

  const runRowAction = (r: SearchResult, action: RowAction) => {
    if (r.type === "app") return;
    if (action === "rename") startRename(r);
    else deleteResult(r);
  };

  const requestPermission = useCallback(async () => {
    setIndex({ kind: "asking" });
    // Step out of the way of the UAC prompt.
    const win = getCurrentWindow();
    await win.setAlwaysOnTop(false).catch(() => {});
    try {
      await backend.reindex();
      setIndex((prev) => (prev.kind === "asking" ? { kind: "indexing" } : prev));
    } catch (err) {
      if (err instanceof BackendError && err.code === "admin_denied") {
        setIndex({ kind: "needs-permission", denied: true });
      } else if (err instanceof BackendError && err.code === "busy") {
        setIndex({ kind: "indexing" });
      } else {
        setIndex({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      }
    } finally {
      await win.setAlwaysOnTop(true).catch(() => {});
      await win.setFocus().catch(() => {});
    }
  }, []);

  // Only on Enter, not as you type: every search uses the user's credits.
  const searchProvider = (text: string) => {
    if (!provider || !text) return;
    const seq = ++webSeq.current;
    setWebState({ kind: "loading", query: text });
    webSearch(provider.id, text)
      .then((results) => {
        if (seq !== webSeq.current) return;
        setWebState({ kind: "done", query: text, results });
        setWebActive(results.length ? 0 : null);
      })
      .catch((err: Error) => seq === webSeq.current && setWebState({ kind: "error", query: text, message: err.message }));
  };

  /** Asks the AI `question`, after searching the web for sources when the
   *  settings say so and there's a provider to search with. */
  const askQuestion = async (question: string, files: string[]) => {
    if (!aiProvider || !question) return;
    const id = ++aiSeq.current;
    const update = (change: (s: AiState) => AiState) => setAiState((s) => (s && s.id === id ? change(s) : s));
    setAiState({ id, question, phase: "reading", answer: "", sources: [], files });
    let sources: AiSource[] = [];
    // Perplexity searches the web itself.
    if (provider && settings.ai.web_sources && aiProvider.id !== "perplexity") {
      // Without sources the AI still answers, from what it knows.
      sources = await webSearch(provider.id, question).then((r) => r.slice(0, 6)).catch(() => []);
      if (id !== aiSeq.current) return;
      update((s) => ({ ...s, sources }));
    }
    try {
      await askAi(
        aiProvider.id,
        aiModel,
        question,
        sources,
        files,
        (text) => update((s) => ({ ...s, phase: "streaming", answer: s.answer + text })),
        (found) => update((s) => ({ ...s, sources: found }))
      );
      update((s) => ({ ...s, phase: "done" }));
    } catch (err) {
      update((s) => ({ ...s, phase: "error", message: (err as Error).message }));
    }
  };

  /** Enter on a question: asks it, unless its answer is already there or
   *  coming. Without an AI chosen, opens the settings to choose one. */
  const submitQuestion = () => {
    if (!aiQuery) return;
    if (!aiProvider) {
      invoke("open_settings").catch((err) => console.error("Failed to open settings:", err));
      return;
    }
    if (aiShown && aiShown.phase !== "error") return;
    askQuestion(aiQuery, sentFiles);
  };

  /** Adds `paths` after the files already attached: those ChatGPT can read,
   *  up to the most a question takes, with a note on any left out. */
  const addFiles = (paths: string[]) => {
    const readable = (p: string) => ATTACHABLE.extensions.includes(p.split(".").pop()?.toLowerCase() ?? "");
    const unreadable = paths.filter((p) => !readable(p));
    const fresh = paths.filter((p) => readable(p) && !attached.includes(p));
    const room = ATTACHABLE.max - attached.length;
    setAttached([...attached, ...fresh.slice(0, Math.max(0, room))]);
    setAttachNote(
      unreadable.length
        ? `${unreadable.length === 1 ? fileNameOf(unreadable[0]) : `${unreadable.length} files`} left out: attach PDFs, images or text files.`
        : fresh.length > room
          ? `Up to ${ATTACHABLE.max} files a question.`
          : null
    );
  };

  // Files dragged onto the window (from the results, or from Explorer) are
  // attached too, while ChatGPT answers; dropping one switches to asking it.
  const [dropping, setDropping] = useState(false);
  const [attachNote, setAttachNote] = useState<string | null>(null);
  const onDropRef = useRef<((paths: string[]) => void) | null>(null);
  // When files were last dropped, for the window that lost focus to the drag.
  const droppedAt = useRef(0);
  onDropRef.current = canAttach
    ? (paths) => {
        addFiles(paths);
        if (mode !== "ai") switchMode("ai");
        else focusSearchBox();
      }
    : null;
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (!onDropRef.current) return setDropping(false);
      if (payload.type === "enter") setDropping(payload.paths.length > 0);
      else if (payload.type === "leave") setDropping(false);
      else if (payload.type === "drop") {
        setDropping(false);
        if (!payload.paths.length) return;
        droppedAt.current = Date.now();
        onDropRef.current(payload.paths);
        // Dragged in from another app, which still has the focus.
        getCurrentWindow().setFocus().catch(() => {});
      }
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  // Ctrl+V while asking ChatGPT attaches what's on the clipboard: files
  // copied in Explorer by their paths, an image that isn't a file (a
  // screenshot) saved first. Text pastes into the box as usual.
  const onPasteRef = useRef<((e: ClipboardEvent) => void) | null>(null);
  onPasteRef.current =
    canAttach && mode === "ai" && !snapMode
      ? (e) => {
          const data = e.clipboardData;
          if (!data) return;
          const files = Array.from(data.files);
          if (!files.length && !data.types.includes("Files") && data.getData("text/plain")) return;
          e.preventDefault();
          invoke<string[]>("clipboard_files")
            .then(async (paths) => {
              if (paths.length) return addFiles(paths);
              const images = files.filter((f) => f.type.startsWith("image/"));
              if (!images.length) return;
              const saved = await Promise.all(
                images.map(async (f) =>
                  invoke<string>("save_pasted_image", new Uint8Array(await f.arrayBuffer()), {
                    headers: { ext: f.type === "image/jpeg" ? "jpg" : f.type.slice("image/".length) },
                  })
                )
              );
              addFiles(saved);
            })
            .catch((err) => setAttachNote(String(err)));
        }
      : null;
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => onPasteRef.current?.(e);
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, []);

  /** Picks files to send with the question, after any already attached. */
  const attachFiles = async () => {
    picking.current = true;
    let picked: string | string[] | null = null;
    try {
      picked = await openDialog({
        multiple: true,
        title: "Attach files for ChatGPT",
        filters: [{ name: "PDFs, images and text files", extensions: ATTACHABLE.extensions }],
      });
    } catch {
      // Closed, or couldn't open: nothing attached.
    } finally {
      picking.current = false;
      focusSearchBox();
    }
    if (!picked) return;
    addFiles(Array.isArray(picked) ? picked : [picked]);
  };

  /** Runs a recent web search again, as Enter on it would. */
  const runRecentWeb = (text: string) => {
    const q = text.slice(RECENT_WEB_PREFIX.length);
    if (!q) return;
    setMode("web");
    setQuery(q);
    remember(q, true);
    const url = urlOf(q);
    if (url) openUrl(url);
    else if (provider) searchProvider(q);
    else searchWeb(settings.web, q, browser.id).catch((err) => console.error("Failed to open browser:", err));
  };

  /** Fills a recent file search into the box, which searches it. */
  const runRecentFile = (text: string) => {
    setQuery(text);
    searchRef.current?.querySelector("textarea")?.focus();
  };

  const openUrl = (url: string) =>
    invoke("open_url", { url, browser: browser.id })
      .then(() => hideWindow())
      .catch((err) => console.error("Failed to open browser:", err));
  const openWebResult = (r: WebResult) => openUrl(r.url);

  /** Enter on a typed URL: opens the site in the chosen browser. */
  const openTypedUrl = () => {
    if (urlQuery === null) return;
    remember(webQuery ?? query, webQuery !== null);
    openUrl(urlQuery);
  };

  /** ArrowDown (or Ctrl+Tab) in the web-search or URL row: the next browser;
   *  ArrowUp (or Ctrl+Shift+Tab) goes back. */
  const cycleBrowser = (back: boolean) => {
    const at = browsers.findIndex((b) => b.id === browser.id);
    const step = back ? -1 : 1;
    chooseBrowser(browsers[(at + step + browsers.length) % browsers.length].id);
  };

  const chooseBrowser = (id: string) => {
    setSavedBrowser(id);
    const s = settingsRef.current;
    saveSettings({ ...s, web: { ...s.web, browser: id } }).catch((err) => console.error("Failed to save browser:", err));
  };

  /** The web-search menu's other half: an engine opens the search in the
   *  browser, a provider shows its results here. Saved as the Search and API
   *  keys settings pages save them. */
  const chooseWebSource = (source: { engine: SearchEngineId | "custom" } | { provider: ProviderId }) => {
    const s = settingsRef.current;
    const web = "engine" in source ? { ...s.web, engine: source.engine, provider: "browser" as const } : { ...s.web, provider: source.provider };
    setSavedProvider(web.provider);
    saveSettings({ ...s, web }).catch((err) => console.error("Failed to save web search:", err));
  };

  /** ArrowDown in the web-search row: the next of the menu's left column, the
   *  browsers and then the providers with a key; ArrowUp goes back. Landing
   *  on a browser opens searches in it, with the engine; on a provider, its
   *  results show here. */
  const cycleWebTarget = (back: boolean) => {
    const targets = [
      ...browsers.map((b) => ({ browser: b.id })),
      ...keyedProviders.map((id) => ({ provider: id })),
    ];
    const at = provider
      ? browsers.length + keyedProviders.indexOf(provider.id)
      : browsers.findIndex((b) => b.id === browser.id);
    const next = targets[(Math.max(at, 0) + (back ? -1 : 1) + targets.length) % targets.length];
    const s = settingsRef.current;
    const web =
      "browser" in next ? { ...s.web, browser: next.browser, provider: "browser" as const } : { ...s.web, provider: next.provider };
    setSavedBrowser(web.browser);
    setSavedProvider(web.provider);
    saveSettings({ ...s, web }).catch((err) => console.error("Failed to save web search:", err));
  };

  /** The type pills under the bar (All, then each group); `back` goes the
   *  other way. */
  const cycleTypeFilter = (back: boolean) => {
    if (groups.length < 2) return;
    const order: (FileGroup | null)[] = [null, ...groups.map((g) => g.id)];
    const at = order.indexOf(activeFilter);
    setTypeFilter(order[(at + (back ? -1 : 1) + order.length) % order.length]);
    reshown.current = false;
    setActiveIndex(0);
  };

  // Tab, while it's held: Q pressed with it steps the type pills instead,
  // so the mode only changes when Tab comes up without a Q.
  const tabHeld = useRef<{ used: boolean } | null>(null);

  const handleKeyUpCapture = (e: ReactKeyboardEvent) => {
    if (e.key !== "Tab" || !tabHeld.current) return;
    const { used } = tabHeld.current;
    tabHeld.current = null;
    if (used || snapMode) return;
    e.preventDefault();
    e.stopPropagation();
    // Along the pills as they're laid out, Clipboard last.
    const order: SearchMode[] = [...SEARCH_MODES, "clipboard"];
    const step = e.shiftKey ? -1 : 1;
    switchMode(order[(order.indexOf(mode) + step + order.length) % order.length]);
  };

  // Results keyboard: runs in the capture phase so InputMessage never sees
  // these keys (its Enter would "send" and clear the box).
  const handleKeyDownCapture = (e: ReactKeyboardEvent) => {
    // The browser menu renders in a portal, but its keys bubble through here.
    if ((e.target as HTMLElement).closest('[data-slot="dropdown-menu-content"]')) return;
    // A name being edited in its row takes its own keys, but for moving to
    // another row.
    if ((e.target as HTMLElement).closest("[data-rename]") && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    // So does a clip's keywords box.
    if ((e.target as HTMLElement).closest("[data-keywords]")) return;
    if (snapMode) {
      if (snap.handleKey(e)) {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }
    // A held Enter repeats; only the first press opens, copies or searches.
    if (e.key === "Enter" && !e.shiftKey && e.repeat) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Tab moves along the mode pills, Shift+Tab back, when it comes up
    // (handleKeyUpCapture). Tab+Q, Q pressed while Tab is held, steps the
    // type pills, Shift+Q back. Ctrl+Tab is the browser for a web search or
    // URL, and the type pills too.
    // Ctrl+Shift+V opens the clipboard history, and closes it again.
    if (e.key.toLowerCase() === "v" && e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      switchMode(mode === "clipboard" ? "files" : "clipboard");
      return;
    }
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      // A held Tab repeats; only a new press starts over (one whose keyup was
      // missed, say as the window hid, included).
      if (!e.repeat || !tabHeld.current) tabHeld.current = { used: false };
      return;
    }
    if (tabHeld.current && e.key.toLowerCase() === "q" && !e.ctrlKey && !e.altKey && !e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      tabHeld.current.used = true;
      if (mode === "files" && showResults) cycleTypeFilter(e.shiftKey);
      return;
    }
    // Backspace in an empty box goes back to searching files.
    if (e.key === "Backspace" && query === "" && mode !== "files") {
      e.preventDefault();
      e.stopPropagation();
      setMode("files");
      return;
    }
    if (clipMode) {
      const current = clipActive === null ? undefined : clips[clipActive];
      const key = e.key.toLowerCase();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!clips.length) return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setClipError(null);
        // Off the end of what's listed, onto the next page if there's more.
        if (step === 1 && clipActive === clips.length - 1 && clipsMore) {
          loadMoreClips(true);
          return;
        }
        setClipActive((i) => (i === null ? 0 : (i + step + clips.length) % clips.length));
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        if (current) pickClip(current, false);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && key === "c") {
        // Text selected in the box copies as usual; otherwise it's the clip.
        const box = e.target as HTMLTextAreaElement | HTMLInputElement;
        if (box.selectionStart !== box.selectionEnd || !current) return;
        e.preventDefault();
        e.stopPropagation();
        pickClip(current, true);
      } else if (e.ctrlKey && !e.shiftKey && !e.altKey && (key === "p" || key === "k" || key === "d")) {
        // Ctrl+P would print, Ctrl+K and Ctrl+D do nothing in the box.
        e.preventDefault();
        e.stopPropagation();
        if (current) runClipAction(current, key === "p" ? "pin" : key === "k" ? "keywords" : "delete");
      }
      return;
    }
    if (mode === "files" && query === "" && e.key !== "Tab") {
      // The recent searches listed under the empty box: ArrowDown enters the
      // list, ArrowUp walks back up and out (with nothing highlighted it
      // still recalls history), Enter runs the highlighted one and Escape
      // drops the highlight.
      if (!showRecentFiles || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setRecentFilesActive((i) => (i === null ? 0 : Math.min(i + 1, recentFiles.length - 1)));
      } else if (recentFilesActive !== null && (e.key === "ArrowUp" || e.key === "Enter" || e.key === "Escape")) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "ArrowUp") setRecentFilesActive(recentFilesActive === 0 ? null : recentFilesActive - 1);
        else if (e.key === "Enter") runRecentFile(recentFiles[recentFilesActive]);
        else setRecentFilesActive(null);
      }
      return;
    }
    if (calcQuery !== null) {
      // No results to move through; Enter copies the answer.
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        copyAnswer();
      }
      return;
    }
    if (urlQuery !== null) {
      // ArrowDown and ArrowUp (or Ctrl+Tab) cycle the browser to open it in;
      // Enter opens it.
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        cycleBrowser(e.key === "ArrowUp");
      } else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Tab") cycleBrowser(e.shiftKey);
        else openTypedUrl();
      }
      return;
    }
    if (aiQuery !== null) {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        submitQuestion();
      }
      return;
    }
    if (webQuery !== null) {
      if (e.key === "Tab") {
        // Ctrl+Tab cycles the browser to search in; Ctrl+Shift+Tab goes back.
        e.preventDefault();
        e.stopPropagation();
        cycleBrowser(e.shiftKey);
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && showRecentWeb) {
        // Like the empty box's list: ArrowDown enters and walks down,
        // ArrowUp walks back up and out.
        e.preventDefault();
        e.stopPropagation();
        setRecentWebActive((i) =>
          e.key === "ArrowDown"
            ? i === null
              ? 0
              : Math.min(i + 1, recentWeb.length - 1)
            : i === null || i === 0
              ? null
              : i - 1
        );
      } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && webResults.length) {
        e.preventDefault();
        e.stopPropagation();
        const step = e.key === "ArrowDown" ? 1 : -1;
        setWebActive((i) => (i === null ? 0 : (i + step + webResults.length) % webResults.length));
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        // With nothing listed to move through, the arrows step through the
        // menu's left column: the browsers, then the providers with a key.
        e.preventDefault();
        e.stopPropagation();
        cycleWebTarget(e.key === "ArrowUp");
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        submit(e.ctrlKey);
      }
      return;
    }
    const current = activeIndex === null ? undefined : visible[activeIndex];
    const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!rowCount) return;
      e.preventDefault();
      e.stopPropagation();
      const step = e.key === "ArrowDown" ? 1 : -1;
      // Out of the name box too: with one row, the active row doesn't change.
      if (renamingId !== null) leaveRename("row");
      setRowAction(null);
      setActiveIndex((i) => (i === null ? 0 : (i + step + rowCount) % rowCount));
    } else if (e.key === "ArrowRight" && plain && current && current.type !== "app") {
      // Onto the row's buttons, once the caret is at the end of the text:
      // before that, ArrowRight still moves the caret.
      const box = e.target as HTMLTextAreaElement;
      const atEnd =
        !(box instanceof HTMLTextAreaElement) ||
        (box.selectionStart === box.value.length && box.selectionEnd === box.value.length);
      if (rowAction === null && !atEnd) return;
      e.preventDefault();
      e.stopPropagation();
      // Rename opens its box at once; past it (the box's own ArrowRight), the
      // buttons are only gone onto, and act on Enter.
      const next = rowAction === null ? 0 : Math.min(rowAction + 1, ROW_ACTIONS.length - 1);
      if (ROW_ACTIONS[next] === "rename") startRename(current);
      else setRowAction(next);
    } else if (e.key === "ArrowLeft" && plain && rowAction !== null && current) {
      // Back along the buttons, then off them onto the row.
      e.preventDefault();
      e.stopPropagation();
      const back = rowAction === 0 ? null : rowAction - 1;
      if (back !== null && ROW_ACTIONS[back] === "rename") startRename(current);
      else setRowAction(back);
    } else if (e.key === "Escape" && rowAction !== null) {
      // Off the buttons, rather than hiding the window.
      e.preventDefault();
      e.stopPropagation();
      setRowAction(null);
    } else if (e.key === "Enter" && !e.shiftKey && rowAction !== null && current) {
      e.preventDefault();
      e.stopPropagation();
      runRowAction(current, ROW_ACTIONS[rowAction]);
    } else if (e.key === "Tab") {
      // Ctrl+Tab: the type pills, like Tab+Q; Ctrl+Shift+Tab goes back.
      e.preventDefault();
      e.stopPropagation();
      cycleTypeFilter(e.shiftKey);
    } else if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      submit(e.ctrlKey);
    }
  };

  /** Enter, or the bar's arrow button: opens the highlighted result, or runs
   *  the web search. `ctrl` is Ctrl+Enter (or Ctrl+click). */
  const submit = (ctrl: boolean) => {
    if (calcQuery !== null) {
      copyAnswer();
      return;
    }
    if (urlQuery !== null) {
      openTypedUrl();
      return;
    }
    if (aiQuery !== null) {
      submitQuestion();
      return;
    }
    if (webQuery !== null) {
      if (!webQuery) {
        if (showRecentWeb && recentWebActive !== null) runRecentWeb(recentWeb[recentWebActive]);
        return;
      }
      remember(webQuery, true);
      // Ctrl+Enter searches in the browser even with a provider.
      if (!provider || ctrl) {
        searchWeb(settings.web, webQuery, browser.id).catch((err) => console.error("Failed to open browser:", err));
      } else if (webResults.length) {
        openWebResult(webResults[webActive ?? 0]);
      } else if (webShown?.kind !== "loading") {
        searchProvider(webQuery);
      }
      return;
    }
    if (fallbackActive !== null) {
      runFallback(FALLBACKS[fallbackActive]);
      return;
    }
    const r = visible[activeIndex ?? 0];
    if (r) openResult(r, ctrl !== enterReveals);
  };

  /** A fallback row picked: the file search's text, asked of the AI or
   *  searched on the web, in that mode. */
  const runFallback = (f: Fallback) => {
    if (!fallbackText) return;
    if (f === "web") {
      runRecentWeb(RECENT_WEB_PREFIX + fallbackText);
      return;
    }
    setMode("ai");
    focusSearchBox();
    // Without an AI chosen, the AI row says where to choose one.
    if (aiProvider) askQuestion(fallbackText, sentFiles);
  };

  // Hide window when pressing Escape (an open menu takes it first)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) hideWindow().catch((err) => console.error("Failed to hide window:", err));
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const showResults = (ready || contentQuery !== null) && results.length > 0;
  // Inside files with nothing listed: a hint, or why there's nothing.
  const showContentNotice = contentQuery !== null && !showResults && (contentQuery === "" || contentShown !== null);
  // Nothing until the first list is in, so an empty panel doesn't flash.
  const showClipPanel = clipMode && (!clipboardOn || clipsFor !== null);
  const showPanel =
    showClipPanel ||
    (!clipMode && index.kind !== "ready" && index.kind !== "checking") ||
    webQuery !== null ||
    aiQuery !== null ||
    urlQuery !== null ||
    showResults ||
    showFallbacks ||
    showContentNotice ||
    showRecentFiles;

  // The menu at the end of the web-search and URL rows: the browser to open
  // in and, for a web search, what searches it (an engine in the browser, or
  // a provider with a key, whose results show here).
  const menuItemClass = "gap-2 py-1 text-[12px] leading-4 text-white focus:text-white";
  const menuCheck = <CheckIcon size={ROW_ICON_SIZE} className="ml-auto shrink-0" />;
  const menuLabel = (text: string) => (
    <div role="presentation" className="px-2 pt-2 pb-1 text-[10px] leading-3 font-medium text-zinc-500 first:pt-1">
      {text}
    </div>
  );
  const usingProvider = provider !== null;
  const browserItems = browsers.map((b) => (
    <DropdownMenuItem key={b.id} className={menuItemClass} onSelect={() => chooseBrowser(b.id)}>
      <BrowserIcon browser={b} size={ROW_ICON_SIZE} />
      <span className="truncate">{b.name}</span>
      {b.id === browser.id && menuCheck}
    </DropdownMenuItem>
  ));
  const webMenu = (withSources: boolean) => (
    <DropdownMenu
      onOpenChange={(open) => {
        setBrowserMenuOpen(open);
        if (open && withSources) loadKeyedProviders();
      }}
    >
      <DropdownMenuTrigger
        className="flex shrink-0 items-center gap-2 rounded-md px-2 py-1 text-[12px] leading-4 text-white outline-hidden transition-colors hover:bg-white/10 focus-visible:bg-white/10 data-[state=open]:bg-white/10"
        aria-label={withSources ? "Browser and search engine" : "Browser to open in"}
      >
        {/* What searches now: a provider with a key, else the browser it opens in. */}
        {withSources && provider ? (
          <>
            <LogoTile src={provider.logo} />
            <span className="max-w-28 truncate">{provider.name}</span>
          </>
        ) : (
          <>
            <BrowserIcon browser={browser} size={ROW_ICON_SIZE} />
            <span className="max-w-28 truncate">{browser.name}</span>
          </>
        )}
        <CaretDownIcon size={ROW_ICON_SIZE} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="end"
        // The window is only as tall as the frame (see the spacer
        // below), so don't let the menu flip up while it catches up.
        avoidCollisions={false}
        className={cn("dark border-white/10 bg-zinc-950 text-white", withSources && "w-88")}
        // Hand focus back to the search box, not the trigger.
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          searchRef.current?.querySelector("textarea")?.focus();
        }}
      >
        {withSources ? (
          // Two columns, so the list stays short enough for the screen: where
          // it opens (and the providers that show results here), and what
          // searches it in the browser.
          <div className="grid grid-cols-2 gap-x-1">
            <div className="flex min-w-0 flex-col">
              {menuLabel("Open in")}
              {browserItems}
              {keyedProviders.length > 0 && (
                <>
                  {menuLabel("Results here")}
                  {PROVIDERS.filter((p) => keyedProviders.includes(p.id)).map((p) => (
                    <DropdownMenuItem key={p.id} className={menuItemClass} onSelect={() => chooseWebSource({ provider: p.id })}>
                      <LogoTile src={p.logo} />
                      <span className="truncate">{p.name}</span>
                      {provider?.id === p.id && menuCheck}
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </div>
            <div className="flex min-w-0 flex-col">
              {menuLabel("Search with")}
              {SEARCH_ENGINES.filter((en) => !("ask" in en)).map((en) => (
                <DropdownMenuItem key={en.id} className={menuItemClass} onSelect={() => chooseWebSource({ engine: en.id })}>
                  <LogoTile src={ENGINE_LOGOS[en.id].src} />
                  <span className="truncate">{en.name}</span>
                  {!usingProvider && settings.web.engine === en.id && menuCheck}
                </DropdownMenuItem>
              ))}
              {settings.web.custom_url && (
                <DropdownMenuItem className={menuItemClass} onSelect={() => chooseWebSource({ engine: "custom" })}>
                  <GlobalSearchIcon size={ROW_ICON_SIZE} className="shrink-0" />
                  <span className="truncate">Custom</span>
                  {!usingProvider && settings.web.engine === "custom" && menuCheck}
                </DropdownMenuItem>
              )}
              {menuLabel("Ask an assistant")}
              {SEARCH_ENGINES.filter((en) => "ask" in en).map((en) => (
                <DropdownMenuItem key={en.id} className={menuItemClass} onSelect={() => chooseWebSource({ engine: en.id })}>
                  <LogoTile src={ENGINE_LOGOS[en.id].src} />
                  <span className="truncate">{en.name}</span>
                  {!usingProvider && settings.web.engine === en.id && menuCheck}
                </DropdownMenuItem>
              ))}
            </div>
          </div>
        ) : (
          browserItems
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );

  return (
    // The window is sized to this frame (see the resize effect), not the
    // screen; the padding is room for the shadow.
    <div ref={frameRef} className="dark relative w-fit p-6 select-none">
      {dropping && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-6 z-50 flex items-center justify-center rounded-xl border border-dashed border-white/40 bg-black/85 text-[12px] leading-4 font-medium text-white"
        >
          Drop to attach for ChatGPT
        </div>
      )}
      <div className="w-110" onKeyDownCapture={handleKeyDownCapture} onKeyUpCapture={handleKeyUpCapture}>
        {/* The row above the bar: the preview on the left, the stat pills on
            the right. Both sit on the row's bottom, so the pills stay just
            above the bar whether the preview is there or not. */}
        {snapMode ? (
          <SnapHeader snap={snap} />
        ) : (
        <div className="mb-2 flex items-end justify-between gap-2">
          {showResults && visible.length > 0 && showPreview && (
            // Its space is kept for as long as there are results (the square
            // fades out for ones with nothing to preview), so the window only
            // grows upwards once rather than as the preview comes and goes.
            <PreviewPanel
              result={visible[Math.min(activeIndex ?? 0, visible.length - 1)]}
              size={PREVIEW_SIZE}
              thumbSize={previewThumbSize()}
              // The pills' hairline, not the panel shadow: its drop would
              // shade the gap below and make it look narrower than theirs.
              style={{ boxShadow: statPillShadow }}
            />
          )}
          {/* ml-auto: stays right when there's no preview to its left. */}
          <div className="ml-auto flex items-center gap-1.5 text-[10px] leading-3 font-medium text-zinc-200 tabular-nums">
            {searchMs !== null && (
              <span className={cn(statPill, "motion-safe:animate-fade-in")} style={{ boxShadow: statPillShadow }}>
                <TimeIcon size={11} />
                {searchMs} ms
              </span>
            )}
            <span className={statPill} style={{ boxShadow: statPillShadow }}>
              <RamNavIcon size={11} />
              {memoryMb === null ? (
                <span className="h-2 w-8 animate-pulse rounded-sm bg-white/15" role="status" aria-label="Reading memory usage" />
              ) : (
                <>{memoryMb} MB</>
              )}
            </span>
          </div>
        </div>
        )}
        <SearchBox
          ref={searchRef}
          maxRows={4}
          value={snapMode ? snap.query : query}
          onValueChange={snapMode ? snap.setQuery : setQuery}
          // "2+3=" already ends in "=": just the answer after it.
          ghost={snapMode || calcAnswer === null ? undefined : query.trimEnd().endsWith("=") ? calcAnswer : `= ${calcAnswer}`}
          placeholder={
            snapMode
              ? "find an open window or an app"
              : mode === "web"
                ? "search the web"
                : mode === "inside"
                  ? "find words inside your files"
                  : mode === "ai"
                    ? `ask ${aiProvider ? aiProvider.short : "AI"} anything`
                    : mode === "clipboard"
                      ? "search what you copied"
                      : "what should i look for you?"
          }
          className="gap-0! bg-black/(--bar-alpha)! p-[5px]! text-white"
          style={{ boxShadow: panelShadow }}
          textareaClassName="placeholder:text-zinc-400!"
          leftSlot={
            snapMode ? (
              <span className="ml-1 flex h-4 items-center rounded-[5px] bg-sky-950 px-1 text-[9px] leading-3 text-sky-200/80 ring-1 ring-sky-500/20">
                Snap windows
              </span>
            ) : canAttach && mode === "ai" ? (
              <button
                type="button"
                onClick={attachFiles}
                disabled={attached.length >= ATTACHABLE.max}
                title={
                  attached.length >= ATTACHABLE.max ? `Up to ${ATTACHABLE.max} files` : "Attach a PDF, an image or a text file, or paste one with Ctrl+V"
                }
                // Concentric with the bar: its radius less the 5px between them.
                style={{ borderRadius: nestedRadius(shape.containerRadius, BAR_INSET) }}
                className="flex items-center gap-1 bg-white/8 pr-2.5 pl-2 text-zinc-200 ring-1 ring-white/10 hover:bg-white/14 hover:text-white disabled:opacity-40 disabled:hover:bg-white/8"
              >
                <PlusIcon size={12} />
                Attach file
              </button>
            ) : undefined
          }
          rightSlot={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={pendingUpdate ? `Settings (update ${pendingUpdate} available)` : "Settings"}
              title={pendingUpdate ? `Update ${pendingUpdate} available` : undefined}
              className="relative"
              onClick={() => invoke("open_settings").catch((err) => console.error("Failed to open settings:", err))}
            >
              <GearNavIcon size={16} />
              {pendingUpdate && <span className="absolute top-1 right-1 size-1.5 rounded-full bg-sky-400" />}
            </Button>
          }
        />

        {snapMode && (
          <div className="mt-2 origin-top overflow-hidden rounded-xl bg-black/(--bar-alpha) text-white" style={{ boxShadow: panelShadow }}>
            <WindowList snap={snap} maxHeight={resultsMaxHeight(screenHeight)} />
          </div>
        )}

        {!snapMode && <ModePills mode={mode} onSelect={switchMode} />}

        {!snapMode && showResults && groups.length > 1 && (
          <TypeFilter
            groups={groups}
            total={results.length}
            selected={activeFilter}
            onSelect={(g) => {
              setTypeFilter(g);
              reshown.current = false;
              setActiveIndex(0);
            }}
          />
        )}

        {!snapMode && showPanel && (
          // Below the bar; the window grows downwards, so the bar never moves.
          <div
            // Rises in when it first appears (results, the web search row or
            // the indexing panel); transform only, so the window resizes once.
            // mt-[7px]: 8px from the pills' ring, as from the bar (mode-pills.tsx).
            className="mt-[7px] origin-top overflow-hidden rounded-xl bg-black/(--bar-alpha) text-white motion-safe:animate-rise-in"
            style={{ boxShadow: panelShadow }}
          >
            {clipMode ? (
              !clipboardOn ? (
                <div className="flex items-center gap-3 p-3">
                  <p className="min-w-0 flex-1 text-[12px] leading-4 text-zinc-400">
                    Clipboard history is off. Turn it on to find what you copy here, kept encrypted on this PC.
                  </p>
                  <button
                    type="button"
                    onClick={turnOnClipboard}
                    className="shrink-0 rounded-md bg-white px-2.5 py-1 text-[11px] leading-4 font-medium text-black hover:bg-white/90"
                  >
                    Turn on
                  </button>
                </div>
              ) : clips.length ? (
                <ClipboardList
                  clips={clips}
                  activeIndex={clipActive}
                  onActiveIndexChange={setClipActive}
                  onPick={pickClip}
                  onAction={runClipAction}
                  editingId={clipEditing}
                  onKeywordsSubmit={submitClipKeywords}
                  onKeywordsCancel={cancelClipKeywords}
                  rowError={clipError}
                  onNearEnd={() => loadMoreClips()}
                  // Less the row of keys under the list.
                  maxHeight={resultsMaxHeight(screenHeight) - 30}
                />
              ) : (
                <p role="status" className="p-3 text-[12px] leading-4 text-zinc-400">
                  {clipsFor?.trim()
                    ? `Nothing you copied matches “${clipsFor.trim()}”.`
                    : "Nothing copied yet. Copy some text or files and it shows up here, kept encrypted on this PC."}
                </p>
              )
            ) : urlQuery !== null ? (
              <div className="flex items-center gap-2 pr-2">
                <button
                  type="button"
                  onClick={openTypedUrl}
                  className="flex min-w-0 flex-1 items-center gap-2 p-3 pr-0 text-left text-[12px] leading-4"
                >
                  <ArrowSquareOutIcon size={ROW_ICON_SIZE} className="shrink-0" />
                  <span className="truncate">Open {webQuery ?? query.trim()}</span>
                </button>
                {webMenu(false)}
              </div>
            ) : aiQuery !== null ? (
              <>
                <div className="flex min-w-0 items-center">
                  <button
                    type="button"
                    onClick={submitQuestion}
                    className={cn(
                      "flex w-full min-w-0 flex-1 items-center gap-2 p-3 text-left text-[12px] leading-4",
                      // An answer follows straight on, 14px under the question as the
                      // panel's other gaps are (streamed-reply.tsx), not across a divider.
                      aiShown && aiShown.phase !== "error" && "pb-2"
                    )}
                  >
                    {aiProvider ? (
                      <>
                        <AiBadge provider={aiProvider} />
                        <span className="truncate">
                          {aiQuery ? `Ask ${aiProvider.short}` : `Type a question to ask ${aiProvider.short}`}
                        </span>                      </>
                    ) : (
                      <span className="truncate text-zinc-400">Choose an AI to ask in Settings → API keys</span>
                    )}
                  </button>
                  {/* OpenAI asks apps that use the plan to say so near where the question is typed,
                      with a way to manage its usage. */}
                  {aiProvider?.id === "chatgpt" && (
                    <>
                      <span className="shrink-0 pr-2 text-[11px] leading-4 whitespace-nowrap text-emerald-400">
                        Using ChatGPT plan
                      </span>
                      <button
                        type="button"
                        onClick={() => openUrl(CHATGPT_USAGE_URL)}
                        className="shrink-0 pr-3 text-[11px] leading-4 text-zinc-300 hover:text-white"
                      >
                        Manage usage
                      </button>
                    </>
                  )}
                </div>
                {canAttach && attachNote && (
                  <p role="status" className="px-3 pb-2 text-[11px] leading-4 text-amber-300/90">
                    {attachNote}
                  </p>
                )}
                {canAttach && attached.length > 0 && (
                  <ul aria-label="Attached files" className="flex flex-wrap gap-1.5 px-3 pb-2">
                    {attached.map((path) => (
                      <li
                        key={path}
                        title={path}
                        className="flex h-5 max-w-48 items-center gap-1 rounded-md bg-white/8 pr-0.5 pl-1 text-[11px] leading-4 text-zinc-200"
                      >
                        <AttachedIcon name={fileNameOf(path)} />
                        <span className="truncate">{fileNameOf(path)}</span>
                        <button
                          type="button"
                          aria-label={`Remove ${fileNameOf(path)}`}
                          onClick={() => {
                            setAttached((files) => files.filter((f) => f !== path));
                            setAttachNote(null);
                            focusSearchBox();
                          }}
                          className="flex size-4 shrink-0 items-center justify-center rounded text-zinc-400 hover:bg-white/10 hover:text-white"
                        >
                          <XNavIcon size={9} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {aiShown && (
                  <div className={cn(aiShown.phase === "error" && "border-t border-white/[0.06]")}>
                    {aiShown.phase === "error" ? (
                      <div className="flex items-start gap-3 p-3">
                        <p role="alert" className="min-w-0 flex-1 text-[12px] leading-4 text-zinc-400">
                          {aiShown.message} <span className="text-zinc-500">
                            <span className={shortcutPill}>Enter</span> asks again.
                          </span>
                        </p>
                        {aiProvider?.id === "chatgpt" && (
                          <button
                            type="button"
                            onClick={() => openUrl(CHATGPT_USAGE_URL)}
                            className="shrink-0 rounded-md bg-white px-2.5 py-1 text-[11px] leading-4 font-medium text-black hover:bg-white/90"
                          >
                            Manage usage
                          </button>
                        )}
                      </div>
                    ) : (
                      <StreamedReply
                        key={aiShown.id}
                        answer={aiShown.answer}
                        sources={aiShown.sources}
                        status={aiShown.phase === "done" ? "done" : aiShown.phase === "streaming" ? "streaming" : "reading"}
                        readingLabel={
                          aiShown.sources.length
                            ? `Reading ${aiShown.sources.length} ${aiShown.sources.length === 1 ? "source" : "sources"}…`
                            : provider && settings.ai.web_sources && aiProvider?.id !== "perplexity"
                              ? "Searching the web…"
                              : "Thinking…"
                        }
                        // Less the question row and the actions under the answer.
                        maxHeight={resultsMaxHeight(screenHeight) - WEB_ROW_HEIGHT - 36}
                        footnote={aiProvider && (aiModel || aiProvider.model || aiProvider.name)}
                        onRegenerate={() => askQuestion(aiShown.question, aiShown.files)}
                        onOpenSource={(src) => openUrl(src.url)}
                      />
                    )}
                  </div>
                )}
              </>
            ) : webQuery !== null ? (
              <>
                <div className="flex items-center gap-2 pr-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (!webQuery) return;
                      remember(webQuery, true);
                      if (provider) searchProvider(webQuery);
                      else searchWeb(settings.web, webQuery, browser.id);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 p-3 pr-0 text-left text-[12px] leading-4"
                  >
                    {provider ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <LogoTile src={provider.logo} />
                        <span className="truncate">
                          {webQuery ? `Search on ${provider.name}` : `Type something to search on ${provider.name}`}
                        </span>
                      </span>
                    ) : (
                      <>
                        {settings.web.engine === "custom" || !ENGINE_LOGOS[settings.web.engine] ? (
                          <GlobalSearchIcon size={ROW_ICON_SIZE} className="shrink-0" />
                        ) : (
                          <LogoTile src={ENGINE_LOGOS[settings.web.engine].src} />
                        )}
                        <span className="truncate">
                          {webSearchLabel(settings.web, webQuery)}
                        </span>
                      </>
                    )}
                  </button>
                  {webMenu(true)}
                </div>
                {showRecentWeb && (
                  <RecentSearches
                    label="Recent web searches"
                    searches={recentWeb}
                    display={(s) => s.slice(1)}
                    bordered
                    active={recentWebActive}
                    onActiveChange={setRecentWebActive}
                    onPick={runRecentWeb}
                  />
                )}
                {webShown && (
                  <div className="border-t border-white/[0.06]">
                    {webShown.kind === "loading" ? (
                      <div className="flex flex-col gap-2 p-3" role="status" aria-label={`Searching ${provider?.name}`}>
                        <div className="h-3 w-3/4 animate-pulse rounded-sm bg-white/10" />
                        <div className="h-3 w-1/2 animate-pulse rounded-sm bg-white/10" />
                      </div>
                    ) : webShown.kind === "error" ? (
                      <p role="alert" className="p-3 text-[12px] leading-4 text-zinc-400">
                        {webShown.message} <span className="text-zinc-500">
                          <span className={shortcutPill}>Ctrl + Enter</span> searches in your browser.
                        </span>
                      </p>
                    ) : webResults.length ? (
                      <WebResults
                        results={webResults}
                        activeIndex={webActive}
                        onActiveIndexChange={setWebActive}
                        onOpen={openWebResult}
                        maxHeight={resultsMaxHeight(screenHeight) - WEB_ROW_HEIGHT}
                      />
                    ) : (
                      <p className="p-3 text-[12px] leading-4 text-zinc-400">No results.</p>
                    )}
                  </div>
                )}
              </>
            ) : showResults || showFallbacks ? (
              <>
                {showResults && (
                  <SearchResults
                    results={visible}
                    // On a fallback row, no file row is highlighted.
                    activeIndex={activeIndex !== null && activeIndex < visible.length ? activeIndex : null}
                    onActiveIndexChange={setActiveIndex}
                    // A click is like Enter, Ctrl+click like Ctrl+Enter.
                    onOpen={(r, ctrl) => openResult(r, ctrl !== enterReveals)}
                    actionIndex={rowAction}
                    onAction={runRowAction}
                    renamingId={renamingId}
                    onRenameSubmit={submitRename}
                    onRenameCancel={cancelRename}
                    onRenameLeave={leaveRename}
                    rowError={rowError}
                    maxHeight={resultsMaxHeight(screenHeight)}
                  />
                )}
                {showFallbacks && (
                  <FallbackRows
                    text={fallbackText}
                    askLabel={aiProvider ? `Ask ${aiProvider.short}` : "Ask AI"}
                    active={fallbackActive}
                    onActiveChange={(i) => setActiveIndex(i === null ? null : visible.length + i)}
                    onPick={runFallback}
                    bordered={showResults}
                  />
                )}
              </>
            ) : showContentNotice ? (
              <ContentNotice query={contentQuery ?? ""} state={contentShown} />
            ) : showRecentFiles ? (
              <RecentSearches
                label="Recent searches"
                searches={recentFiles}
                active={recentFilesActive}
                onActiveChange={setRecentFilesActive}
                onPick={runRecentFile}
              />
            ) : (
              <IndexPanel state={index} onAllow={requestPermission} />
            )}
          </div>
        )}
        {/* The menu opens below the bar, outside the frame; the window only
            covers the frame, so make room for it while it's open. */}
        {browserMenuOpen && (webQuery !== null || urlQuery !== null) && <div style={{ height: menuHeight }} />}
      </div>
    </div>
  );
}

/** Under a content search with no results: what to type, or why nothing
 *  came back. */
function ContentNotice({ query, state }: { query: string; state: ContentState["kind"] | null }) {
  const openIndexing = () => invoke("open_indexing_options").catch((err) => console.error("Failed to open indexing options:", err));
  return (
    <p role="status" className="p-3 text-[12px] leading-4 text-zinc-400">
      {query === "" ? (
        "Type words to find the files that contain them."
      ) : state === "off" ? (
        "Windows Search is turned off, so file contents can't be searched. Turn on the Windows Search service to use it."
      ) : state === "failed" ? (
        "Windows Search couldn't answer that search."
      ) : (
        <>
          No files Windows has indexed contain “{query}”.{" "}
          <button
            type="button"
            onClick={openIndexing}
            className="text-zinc-300 underline decoration-white/30 underline-offset-2 hover:text-white"
          >
            Choose indexed folders
          </button>
        </>
      )}
    </p>
  );
}

/** Recent searches in a panel of their own: file searches under the empty
 *  box, web searches under the web-search row while nothing is typed in Web.
 *  Picking one runs it again. */
function RecentSearches({
  label,
  searches,
  display = (s) => s,
  bordered = false,
  active,
  onActiveChange,
  onPick,
}: {
  label: string;
  /** Newest first. */
  searches: string[];
  /** What a search reads as in the list (web searches drop their "/"). */
  display?: (search: string) => string;
  /** A hairline above, when it sits under another row. */
  bordered?: boolean;
  active: number | null;
  onActiveChange: (index: number | null) => void;
  onPick: (search: string) => void;
}) {
  return (
    <div
      role="listbox"
      aria-label={label}
      onMouseLeave={() => onActiveChange(null)}
      className={cn("flex flex-col p-1.5", bordered && "border-t border-white/[0.06]")}
    >
      {searches.map((s, i) => (
        <div
          key={s}
          role="option"
          aria-selected={i === active}
          onMouseMove={() => i !== active && onActiveChange(i)}
          onClick={() => onPick(s)}
          className={cn(
            "flex h-7 cursor-pointer items-center gap-2 rounded-md px-2 text-[12px] leading-4 transition-colors duration-80",
            i === active ? "bg-white/10 text-white" : "text-zinc-400"
          )}
        >
          <ClockCounterClockwiseIcon size={ROW_ICON_SIZE} className="shrink-0" />
          <span className="truncate">{display(s)}</span>
        </div>
      ))}
    </div>
  );
}

function IndexPanel({ state, onAllow }: { state: IndexState; onAllow: () => void }) {
  if (state.kind === "needs-permission" || state.kind === "asking") {
    const denied = state.kind === "needs-permission" && state.denied;
    return (
      <div className="flex flex-col gap-3 p-4">
        <div className="flex flex-col gap-1">
          <span className="text-[13px] leading-4 font-semibold">Index your drives</span>
          <span className="text-[12px] leading-4 text-zinc-400">
            {denied
              ? "Permission was declined. Search can't find anything until your drives are indexed."
              : "Better Search reads your drives' file list once so every search is instant. Windows will ask for administrator permission."}
          </span>
        </div>
        <button
          type="button"
          onClick={onAllow}
          disabled={state.kind === "asking"}
          className="self-start rounded-lg bg-white px-3 py-1.5 text-[12px] font-semibold text-black transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {state.kind === "asking" ? "Waiting for permission…" : denied ? "Try again" : "Allow and index"}
        </button>
      </div>
    );
  }

  if (state.kind === "indexing") {
    const p = state.progress;
    const pct = p && p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
    return (
      <div className="flex flex-col gap-2 p-4">
        <span className="text-[12px] leading-4 text-zinc-300">
          {p ? `${p.phase === "reading" ? "Reading" : "Saving"} ${p.drive}…` : "Indexing your drives…"}
          {pct !== null && <span className="text-zinc-500"> {pct}%</span>}
        </span>
        <div className="h-1 overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-white transition-[width] duration-300"
            style={{ width: pct === null ? "10%" : `${pct}%` }}
          />
        </div>
      </div>
    );
  }

  if (state.kind === "error") {
    return (
      <div className="flex flex-col gap-3 p-4">
        <span className="text-[12px] leading-4 text-zinc-400">Indexing failed: {state.message}</span>
        <button
          type="button"
          onClick={onAllow}
          className="self-start rounded-lg bg-white px-3 py-1.5 text-[12px] font-semibold text-black transition-opacity hover:opacity-90"
        >
          Try again
        </button>
      </div>
    );
  }

  return null;
}

export default App;
