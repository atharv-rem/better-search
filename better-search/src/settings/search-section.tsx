// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { SEARCH_ENGINES, webSearchUrl, type Settings } from "@/lib/settings";
import { backend, type ClipStats } from "@/lib/backend";
import { BrowserIcon, useInstalledBrowsers } from "@/components/browser-icon";
import {
  CheckNavIcon,
  ClearNavIcon,
  ClipboardNavIcon,
  EnterNavIcon,
  EyeNavIcon,
  FileNavIcon,
  FolderOpenNavIcon,
  GlobeNavIcon,
  HistoryNavIcon,
  MagnifierNavIcon,
  TrashNavIcon,
} from "@/lib/nav-icons";
import { cn } from "@/lib/utils";
import { ENGINE_LOGOS } from "@/lib/engine-logos";
import { ActionButton, Card, Group, Keys, Row, Segmented, Switch } from "@/settings/controls";

type Save = (change: (s: Settings) => Settings) => Promise<string | null>;

const RESULT_LIMITS = [25, 50, 100, 200, 500].map((n) => ({ value: n, label: String(n) }));

const ENTER_ACTIONS = [
  { value: "open", label: "Open the file", description: "In the app it belongs to.", icon: FileNavIcon },
  { value: "reveal", label: "Show in Explorer", description: "Its folder, with it selected.", icon: FolderOpenNavIcon },
] as const;

export function SearchSection({ settings, save }: { settings: Settings; save: Save }) {
  const { search } = settings;
  const set = (change: Partial<Settings["search"]>) => save((s) => ({ ...s, search: { ...s.search, ...change } }));
  const [cleared, setCleared] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);
  const enter = search.enter_reveals ? "reveal" : "open";

  return (
    <>
      <Group>
        <Row label="Results per search" description="The most matches a search lists." icon={<MagnifierNavIcon size={18} />}>
          <Segmented
            label="Results"
            value={search.max_results}
            // A limit picked elsewhere (the file) still shows.
            options={
              RESULT_LIMITS.some((o) => o.value === search.max_results)
                ? RESULT_LIMITS
                : [...RESULT_LIMITS, { value: search.max_results, label: String(search.max_results) }]
            }
            onChange={(max_results) => set({ max_results })}
          />
        </Row>
        <div>
          <Row
            label="Enter on a result"
            description="Pick what Enter does. Ctrl + Enter does the other."
            icon={<EnterNavIcon size={18} />}
          />
          <div role="radiogroup" aria-label="Enter on a result" className="grid grid-cols-2 gap-2 px-3.5 pb-3.5">
            {ENTER_ACTIONS.map(({ value, label, description, icon: Icon }) => {
              const chosen = value === enter;
              return (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={chosen}
                  onClick={() => set({ enter_reveals: value === "reveal" })}
                  className={cn(
                    "group relative isolate flex items-start gap-3 overflow-hidden rounded-xl p-3 text-left ring-1 transition-[background-color,box-shadow] duration-200 outline-hidden focus-visible:ring-[#6B97FF]",
                    chosen
                      ? "bg-linear-to-b from-white/[0.075] to-white/[0.02] shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_10px_24px_-14px_rgb(0_0_0/0.9)] ring-white/[0.16]"
                      : "bg-white/[0.012] ring-white/[0.06] hover:bg-white/[0.03] hover:ring-white/[0.1]"
                  )}
                >
                  {/* A soft light from the top left, only on the chosen one. */}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute -top-12 -left-10 -z-10 size-36 rounded-full bg-white/[0.07] blur-2xl transition-opacity duration-300",
                      chosen ? "opacity-100" : "opacity-0"
                    )}
                  />
                  <span
                    className={cn(
                      "flex size-9 shrink-0 items-center justify-center rounded-[9px] ring-1 transition-colors duration-200",
                      chosen
                        ? "bg-linear-to-b from-zinc-600 to-zinc-800 text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.18),0_4px_10px_-4px_rgb(0_0_0/0.8)] ring-white/[0.12]"
                        : "bg-white/[0.035] text-zinc-500 ring-white/[0.05] group-hover:text-zinc-300"
                    )}
                  >
                    <Icon size={18} />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5 pt-px">
                    <span className={cn("text-[12px] leading-4 font-medium transition-colors", chosen ? "text-white" : "text-zinc-300")}>
                      {label}
                    </span>
                    <span className="text-[11px] leading-4 text-zinc-500">{description}</span>
                    <Keys keys={chosen ? ["Enter"] : ["Ctrl", "Enter"]} className={cn("mt-2 transition-opacity", !chosen && "opacity-60")} />
                  </span>
                  <span
                    aria-hidden="true"
                    className={cn(
                      "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full transition-all duration-200",
                      chosen
                        ? "bg-white shadow-[0_0_0_3px_rgb(255_255_255/0.08),0_0_12px_rgb(255_255_255/0.25)]"
                        : "ring-1 ring-white/15 group-hover:ring-white/30"
                    )}
                  >
                    <span className={cn("size-1.5 rounded-full bg-black transition-transform duration-200", chosen ? "scale-100" : "scale-0")} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </Group>
      <Group>
        <Row label="Preview" description="Show a thumbnail or the first lines of the selected result." icon={<EyeNavIcon size={18} />}>
          <Switch checked={search.show_preview} onChange={(show_preview) => set({ show_preview })} label="Preview" />
        </Row>
        <Row
          label="Clear the search when closed"
          description="Start from an empty box instead of your last search."
          icon={<ClearNavIcon size={18} />}
        >
          <Switch
            checked={search.clear_on_close}
            onChange={(clear_on_close) => set({ clear_on_close })}
            label="Clear the search when closed"
          />
        </Row>
      </Group>
      <Group>
        <Row
          label="Recent searches"
          description="List your last searches under the empty search box. Turning this off forgets them."
          error={clearError}
          icon={<HistoryNavIcon size={18} />}
        >
          {search.remember_recent && (
            <ActionButton
              disabled={cleared}
              onClick={() =>
                invoke("clear_recent_searches")
                  .then(() => {
                    setCleared(true);
                    setClearError(null);
                  })
                  .catch((err) => setClearError(String(err)))
              }
            >
              {cleared ? <CheckNavIcon size={14} /> : <TrashNavIcon size={14} />}
              {cleared ? "Cleared" : "Clear"}
            </ActionButton>
          )}
          <Switch
            checked={search.remember_recent}
            onChange={(remember_recent) => {
              setCleared(false);
              set({ remember_recent });
            }}
            label="Recent searches"
          />
        </Row>
      </Group>
      <ClipboardGroup settings={settings} save={save} />
    </>
  );
}

/** The clipboard history: on or off (off deletes it), and clearing it. */
function ClipboardGroup({ settings, save }: { settings: Settings; save: Save }) {
  const on = settings.clipboard.enabled;
  const [stats, setStats] = useState<ClipStats | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const refresh = () =>
    backend
      .clipStats()
      .then(setStats)
      .catch(() => setStats(null));
  useEffect(() => {
    refresh();
  }, [on]);
  const kept = stats?.exists ? stats.clips : 0;
  const pinned = stats?.exists ? stats.pinned : 0;
  return (
    <Group footer="Kept on this PC only, encrypted for your Windows account. Anything a password manager marks as private is never kept.">
      <Row
        label="Clipboard history"
        description={
          on
            ? kept
              ? `${kept.toLocaleString()} ${kept === 1 ? "clip" : "clips"} kept${pinned ? `, ${pinned} pinned` : ""}. Find them with the Clipboard pill or Ctrl + Shift + V. Turning this off deletes them.`
              : "Find what you copy with the Clipboard pill or Ctrl + Shift + V. Turning this off deletes the history."
            : "Keep what you copy, to search and paste it again from the search window."
        }
        error={error}
        icon={<ClipboardNavIcon size={18} />}
      >
        {on && kept > pinned && (
          <ActionButton
            disabled={cleared}
            title={pinned ? "Pinned clips stay" : undefined}
            onClick={() =>
              backend
                .clearClips()
                .then(() => {
                  setCleared(true);
                  setError(null);
                  refresh();
                })
                .catch((err) => setError(String(err)))
            }
          >
            {cleared ? <CheckNavIcon size={14} /> : <TrashNavIcon size={14} />}
            {cleared ? "Cleared" : "Clear"}
          </ActionButton>
        )}
        <Switch
          checked={on}
          onChange={(enabled) => {
            setCleared(false);
            save((s) => ({ ...s, clipboard: { ...s.clipboard, enabled } }));
          }}
          label="Clipboard history"
        />
      </Row>
    </Group>
  );
}

export function WebSection({ settings, save }: { settings: Settings; save: Save }) {
  const { web } = settings;
  const browsers = useInstalledBrowsers(null);
  const browser = browsers.find((b) => b.id === web.browser) ?? browsers[0];
  // "Custom" shows the URL box before a URL is saved; searches keep using the
  // saved engine until one is.
  const [customOpen, setCustomOpen] = useState(web.engine === "custom");
  const [draftUrl, setDraftUrl] = useState(web.custom_url || "https://");
  const [urlError, setUrlError] = useState<string | null>(null);
  useEffect(() => {
    if (web.engine === "custom") setCustomOpen(true);
  }, [web.engine]);
  useEffect(() => {
    if (web.custom_url) setDraftUrl(web.custom_url);
  }, [web.custom_url]);

  const setWeb = (change: Partial<Settings["web"]>) => save((s) => ({ ...s, web: { ...s.web, ...change } }));

  const chooseEngine = async (engine: Settings["web"]["engine"]) => {
    setUrlError(null);
    if (engine === "custom") {
      setCustomOpen(true);
      if (web.custom_url) setUrlError(await setWeb({ engine }));
      return;
    }
    setCustomOpen(false);
    setUrlError(await setWeb({ engine }));
  };

  const saveUrl = async () => {
    if (web.engine === "custom" && draftUrl.trim() === web.custom_url) return;
    setUrlError(await setWeb({ engine: "custom", custom_url: draftUrl }));
  };

  const engine = customOpen ? null : (SEARCH_ENGINES.find((e) => e.id === web.engine) ?? SEARCH_ENGINES[0]);
  const asks = engine !== null && "ask" in engine;
  const example = asks ? "why is the sky blue" : "cats";
  const previewUrl = customOpen && !web.custom_url ? draftUrl : webSearchUrl(customOpen ? { ...web, engine: "custom" } : web, example);

  return (
    <>
      {/* What a web search does, live: what's typed, and where it goes. */}
      <section className="flex flex-col gap-3 rounded-xl bg-[#0c0c0c] p-4 ring-1 ring-white/[0.07]">
        <div className="flex h-10 items-center gap-2.5 rounded-lg bg-black px-3 ring-1 ring-white/10">
          <MagnifierNavIcon size={14} className="shrink-0 text-zinc-500" />
          <span className="flex h-5 shrink-0 items-center gap-1 rounded-[5px] bg-red-950 px-1.5 text-[11px] text-red-200 ring-1 ring-red-400/45">
            <GlobeNavIcon size={11} className="text-red-400" />
            Web
          </span>
          <span className="truncate text-[13px] text-white">{example}</span>
          <span className="h-4 w-px shrink-0 bg-white/70 motion-safe:animate-pulse" />
          <span className="ml-auto shrink-0">
            <Keys keys={["Enter"]} />
          </span>
        </div>
        <div className="flex min-w-0 items-center gap-2.5 px-1">
          <span className="grid size-6 shrink-0 place-items-center rounded-md bg-white/[0.04] ring-1 ring-white/[0.06]">
            {browser && <BrowserIcon browser={browser} size={14} />}
          </span>
          <span className="min-w-0 flex-1 truncate text-[11px] leading-4 text-zinc-400">
            {asks ? "Asks" : "Searches"} <span className="text-zinc-200">{engine?.name ?? "your search URL"}</span> in{" "}
            <span className="text-zinc-200">{browser?.name ?? "your browser"}</span>
          </span>
          <span className="max-w-[45%] truncate font-mono text-[10px] text-zinc-500">{displayUrl(previewUrl)}</span>
        </div>
      </section>

      <Card title="Search engine" aside={customOpen ? "Custom" : engine?.name}>
        <EngineGrid label="Search the web" engines={SEARCH_ENGINES.filter((e) => !("ask" in e))} selected={customOpen ? "custom" : web.engine} onPick={chooseEngine} />
        <EngineGrid label="Ask an assistant" engines={SEARCH_ENGINES.filter((e) => "ask" in e)} selected={customOpen ? "custom" : web.engine} onPick={chooseEngine} />
        <div className="flex flex-col gap-2 px-3.5 py-3">
          <OptionTile selected={customOpen} onClick={() => chooseEngine("custom")}>
            <Monogram text="%s" />
            <span className="flex min-w-0 flex-col">
              <span className="text-[12px] leading-4 text-white">Custom</span>
              <span className="truncate text-[11px] leading-4 text-zinc-500">Any site, with %s where your search goes</span>
            </span>
          </OptionTile>
          {customOpen && (
            <div className="flex flex-col gap-1">
              <input
                value={draftUrl}
                onChange={(e) => setDraftUrl(e.target.value)}
                onBlur={saveUrl}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                placeholder="https://example.com/search?q=%s"
                aria-label="Search URL"
                spellCheck={false}
                autoFocus={!web.custom_url}
                className="h-8 w-full rounded-lg bg-black px-3 font-mono text-[11px] leading-4 text-white ring-1 ring-white/10 outline-hidden placeholder:text-zinc-600 focus:ring-[#6B97FF]"
              />
              {urlError && (
                <span role="alert" className="px-1 text-[11px] leading-4 text-red-400">
                  {urlError}
                </span>
              )}
            </div>
          )}
        </div>
      </Card>

      <Card title="Browser" aside="Where web searches open">
        <div className="grid grid-cols-2 gap-2 px-3.5 py-3">
          {browsers.map((b) => (
            <OptionTile key={b.id} selected={b.id === browser?.id} onClick={() => setWeb({ browser: b.id })}>
              <span className="grid size-7 shrink-0 place-items-center rounded-md bg-white/[0.04] ring-1 ring-white/[0.06]">
                <BrowserIcon browser={b} size={16} />
              </span>
              <span className="truncate text-[12px] leading-4 text-white">{b.name}</span>
            </OptionTile>
          ))}
        </div>
      </Card>
    </>
  );
}

/** "https://www.google.com/search?q=cats" as "google.com/search?q=cats". */
function displayUrl(url: string) {
  return url.replace(/^https?:\/\//, "").replace(/^www\./, "");
}

/** A pickable option: a raised tile, ringed and checked when it's the one. */
function OptionTile({ selected, onClick, children }: { selected: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={cn(
        "flex h-11 min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-start ring-1 transition-[background-color,box-shadow] duration-150 outline-hidden ring-inset focus-visible:ring-[#6B97FF]",
        selected ? "bg-white/[0.07] ring-white/25" : "bg-white/[0.02] ring-white/[0.06] hover:bg-white/[0.04]"
      )}
    >
      {children}
      <span
        className={cn(
          "ml-auto grid size-4 shrink-0 place-items-center rounded-full transition-colors",
          selected ? "bg-white text-black" : "ring-1 ring-white/15 ring-inset"
        )}
      >
        {selected && (
          <svg viewBox="0 0 10 10" width={10} height={10} aria-hidden="true">
            <path d="M2.2 5.2 4.2 7.1 7.8 3.2" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        )}
      </span>
    </button>
  );
}

function EngineLogo({ id }: { id: (typeof SEARCH_ENGINES)[number]["id"] }) {
  const logo = ENGINE_LOGOS[id];
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-white/[0.06] ring-1 ring-white/[0.08]">
      <img src={logo.src} alt="" draggable={false} className={cn("size-4 object-contain", logo.mono && "invert")} />
    </span>
  );
}

/** Text on a small tile, for an option without a logo. */
function Monogram({ text }: { text: string }) {
  return (
    <span className="grid size-7 shrink-0 place-items-center rounded-md bg-gradient-to-b from-white/[0.08] to-white/[0.03] text-[12px] font-semibold text-zinc-200 ring-1 ring-white/[0.08]">
      {text}
    </span>
  );
}

function EngineGrid<T extends (typeof SEARCH_ENGINES)[number]>({
  label,
  engines,
  selected,
  onPick,
}: {
  label: string;
  engines: readonly T[];
  selected: string;
  onPick: (id: T["id"]) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex flex-col gap-2 px-3.5 pt-3 pb-1 [&+&]:pt-2">
      <span className="text-[11px] leading-4 text-zinc-500">{label}</span>
      <div className="grid grid-cols-2 gap-2">
        {engines.map((e) => (
          <OptionTile key={e.id} selected={selected === e.id} onClick={() => onPick(e.id)}>
            <EngineLogo id={e.id} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-[12px] leading-4 text-white">{e.name}</span>
              <span className="truncate font-mono text-[10px] leading-4 text-zinc-500">{displayUrl(e.url).split("/")[0]}</span>
            </span>
          </OptionTile>
        ))}
      </div>
    </div>
  );
}
