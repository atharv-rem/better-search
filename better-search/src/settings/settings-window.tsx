// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ComponentType } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import { Channel, invoke } from "@tauri-apps/api/core";
import { ArrowClockwiseIcon, DownloadSimpleIcon } from "@/lib/phosphor";
import {
  GearNavIcon,
  GlobeNavIcon,
  HardDriveNavIcon,
  HouseNavIcon,
  InfoNavIcon,
  KeyNavIcon,
  PowerNavIcon,
  MagnifierNavIcon,
  TerminalNavIcon,
  UpdateNavIcon,
  WrenchNavIcon,
  type NavIconProps,
} from "@/lib/nav-icons";
import { saveSettings, useSettings, type Settings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { usePendingUpdate } from "@/lib/update";
import { panelShadow } from "@/lib/surface-classes";
import { ActionButton, Group, Row } from "@/settings/controls";
import { AboutSection } from "@/settings/about-section";
import { UpdateFigure } from "@/settings/update-figure";
import { ApiKeysSection } from "@/settings/api-keys-section";
import { GeneralSection } from "@/settings/general-section";
import { HomeSection } from "@/settings/home-section";
import { isHeldOpen } from "@/settings/keep-open";
import { IndexingSection } from "@/settings/indexing-section";
import { SearchSection, WebSection } from "@/settings/search-section";
import { ShortcutsSection } from "@/settings/shortcuts-section";
import { TroubleshootingSection } from "@/settings/troubleshooting-section";

type Save = (change: (s: Settings) => Settings) => Promise<string | null>;
type SectionProps = { settings: Settings; save: Save };

const SECTIONS: { id: string; name: string; icon: ComponentType<NavIconProps>; Content: ComponentType<SectionProps> }[] = [
  { id: "home", name: "Home", icon: HouseNavIcon, Content: () => null },
  { id: "general", name: "General", icon: GearNavIcon, Content: GeneralSection },
  { id: "indexing", name: "Indexing", icon: HardDriveNavIcon, Content: IndexingSection },
  { id: "search", name: "Search", icon: MagnifierNavIcon, Content: SearchSection },
  { id: "web", name: "Web search", icon: GlobeNavIcon, Content: WebSection },
  { id: "shortcuts", name: "Shortcuts", icon: TerminalNavIcon, Content: ShortcutsSection },
  { id: "api-keys", name: "API keys", icon: KeyNavIcon, Content: ApiKeysSection },
  { id: "troubleshooting", name: "Troubleshoot", icon: WrenchNavIcon, Content: TroubleshootingSection },
  { id: "about", name: "About", icon: InfoNavIcon, Content: AboutSection },
  { id: "update", name: "Update", icon: UpdateNavIcon, Content: UpdateSection },
];

const SECTION_KEY = "settings-section";

// What the Update entry in the sidebar reads while an update downloads and
// installs; null shows its usual name. Lives outside the page so it holds
// when another page is open.
let updateLabel: string | null = null;
const updateLabelListeners = new Set<() => void>();
function setUpdateLabel(label: string | null) {
  if (label === updateLabel) return;
  updateLabel = label;
  updateLabelListeners.forEach((fn) => fn());
}
function useUpdateLabel() {
  return useSyncExternalStore(
    (fn) => {
      updateLabelListeners.add(fn);
      return () => updateLabelListeners.delete(fn);
    },
    () => updateLabel
  );
}

function loadSection() {
  try {
    const id = localStorage.getItem(SECTION_KEY);
    return SECTIONS.some((s) => s.id === id) ? id! : SECTIONS[0].id;
  } catch {
    return SECTIONS[0].id; // storage unavailable
  }
}

function closeWindow() {
  getCurrentWindow()
    .close()
    .catch(() => {});
}

export function SettingsWindow() {
  const settings = useSettings();
  const [sectionId, setSectionId] = useState(loadSection);
  const section = SECTIONS.find((s) => s.id === sectionId) ?? SECTIONS[0];
  const pendingUpdate = usePendingUpdate();
  const updateNavLabel = useUpdateLabel();
  const latest = useRef(settings);
  latest.current = settings;

  // Each change applies to the newest settings, not the ones a control last
  // rendered with. Resolves with a message to show if it wasn't saved.
  const save = useCallback<Save>(async (change) => {
    if (!latest.current) return null;
    try {
      latest.current = await saveSettings(change(latest.current));
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, []);

  const choose = (id: string) => {
    setSectionId(id);
    try {
      localStorage.setItem(SECTION_KEY, id);
    } catch {
      // not remembered; still shows
    }
  };

  // Esc closes, unless a menu or the shortcut recorder took it.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) closeWindow();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // A click outside the window closes it. Only once it has had focus, so it
  // can't close before it ever opened.
  useEffect(() => {
    const win = getCurrentWindow();
    // A new window usually gets focus before the listener below is set up,
    // so that focus event is missed; the page's own focus says it had it.
    let had = document.hasFocus();
    const onFocus = () => (had = true);
    window.addEventListener("focus", onFocus);
    const unlisten = win.onFocusChanged(({ payload: focused }) => {
      if (focused) had = true;
      else if (had && !isHeldOpen()) closeWindow();
    });
    unlisten
      .then(() => win.isFocused())
      .then((focused) => (had ||= focused))
      .catch(() => {});
    return () => {
      window.removeEventListener("focus", onFocus);
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, []);

  return (
    // The padding is transparent window, room for the shadow (lib.rs sizes
    // the window to match).
    <div className="h-screen w-screen p-6">
    <div
      className="dark flex size-full overflow-hidden rounded-[14px] bg-black text-white select-none"
      style={{ boxShadow: panelShadow }}
    >
      <nav
        data-tauri-drag-region
        aria-label="Settings sections"
        className="flex w-32 shrink-0 flex-col gap-0.5 rounded-l-[14px] bg-[#070707] p-2"
      >
        {SECTIONS.map(({ id, name, icon: Icon }) => {
          const active = id === section.id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => choose(id)}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] leading-4 transition-colors",
                active ? "bg-white/[0.08] text-white" : "text-zinc-400 hover:bg-white/[0.04] hover:text-white"
              )}
            >
              {/* Light grey front parts, a dark grey body and a mid grey overlap, in every state. */}
              <span className="relative flex size-4 shrink-0 items-center justify-center text-zinc-300">
                <Icon size={14} />
                {id === "update" && pendingUpdate && (
                  <span
                    className="absolute -top-px -right-px size-1.5 rounded-full bg-red-500 ring-2 ring-[#070707]"
                    aria-label="Update available"
                  />
                )}
              </span>
              <span className="truncate">{(id === "update" && updateNavLabel) || name}</span>
            </button>
          );
        })}

        {/* Pinned to the bottom: stops the app. */}
        <button
          type="button"
          onClick={() => invoke("quit_app")}
          className="group mt-auto flex h-7 items-center gap-2 rounded-md px-2 text-left text-[12px] leading-4 text-zinc-400 transition-colors hover:bg-red-500/10 hover:text-red-400"
        >
          <span className="flex size-4 shrink-0 items-center justify-center text-zinc-300 transition-colors group-hover:text-red-400">
            <PowerNavIcon size={14} />
          </span>
          <span className="truncate">Quit</span>
        </button>
      </nav>

      <main className="relative flex min-w-0 flex-1 flex-col">
        {section.id === "home" ? (
          <div key="home" className="absolute inset-0 motion-safe:animate-fade-in">
            <HomeSection />
          </div>
        ) : null}
        {/* Drag strip over the content's top padding, so it takes no room: the
            gap above a page matches the 20px at its sides. */}
        <header data-tauri-drag-region className="absolute inset-x-0 top-0 z-10 h-5" />
        {section.id !== "home" && (
          <div className="flex-1 overflow-y-auto p-5 select-text">
            {settings ? (
              <div key={section.id} className="mx-auto flex max-w-[560px] flex-col gap-4 motion-safe:animate-fade-in">
                <section.Content settings={settings} save={save} />
              </div>
            ) : (
              <div className="mx-auto h-40 max-w-[560px] animate-pulse rounded-xl bg-white/[0.04]" role="status" aria-label="Loading settings" />
            )}
          </div>
        )}
      </main>
    </div>
    </div>
  );
}

type UpdateState =
  | { kind: "idle" }
  | { kind: "unavailable" } // this build has no updater config
  | { kind: "checking" }
  | { kind: "latest" }
  | { kind: "available"; version: string }
  | { kind: "downloading"; percent: number | null }
  | { kind: "installing" }
  | { kind: "error"; message: string };

/** install_update's progress (update.rs). */
type UpdateProgress =
  | { event: "Started"; data: { contentLength: number | null } }
  | { event: "Progress"; data: { chunkLength: number } }
  | { event: "Finished" };

function UpdateSection() {
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<UpdateState>({ kind: "idle" });
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
    invoke<boolean>("can_update")
      .then((can) => !can && setUpdate({ kind: "unavailable" }))
      .catch(() => {});
  }, []);

  // The daily check found one: fetch it so the page offers it straight away.
  const pendingUpdate = usePendingUpdate();
  useEffect(() => {
    if (pendingUpdate && (update.kind === "idle" || update.kind === "latest")) checkForUpdate();
  }, [pendingUpdate]);

  const checkForUpdate = async () => {
    setUpdate({ kind: "checking" });
    try {
      // In the shell, which waits less on a GitHub address that doesn't answer (update.rs).
      const version = await invoke<string | null>("check_update");
      setUpdate(version ? { kind: "available", version } : { kind: "latest" });
    } catch (err) {
      setUpdate({ kind: "error", message: `Couldn't check for updates: ${err}` });
    }
  };

  // Windows closes the app to run the installer, which opens it again after.
  const install = async () => {
    let total = 0;
    let done = 0;
    setUpdate({ kind: "downloading", percent: null });
    setUpdateLabel("Updating…");
    try {
      const onProgress = new Channel<UpdateProgress>();
      onProgress.onmessage = (event) => {
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        else if (event.event === "Progress") {
          done += event.data.chunkLength;
          setUpdate({ kind: "downloading", percent: total ? Math.min(100, Math.round((done / total) * 100)) : null });
        } else {
          setUpdate({ kind: "installing" });
          setUpdateLabel("Installing…");
        }
      };
      await invoke("install_update", { onProgress });
    } catch (err) {
      setUpdateLabel(null);
      setUpdate({ kind: "error", message: `Couldn't install the update: ${err}` });
    }
  };

  const status = {
    idle: null,
    unavailable: "This build can't update itself.",
    checking: "Checking for updates…",
    latest: "You're on the latest version.",
    available: update.kind === "available" ? `Version ${update.version} is available.` : null,
    downloading:
      update.kind === "downloading"
        ? `Downloading the update${update.percent === null ? "…" : ` ${update.percent}%`}`
        : null,
    installing: "Installing. Better Search will restart.",
    error: null,
  }[update.kind];
  const busy = update.kind === "checking" || update.kind === "downloading" || update.kind === "installing";

  return (
    <>
      <div className="py-2">
        <UpdateFigure
          state={update.kind === "unavailable" ? "idle" : update.kind}
          percent={update.kind === "downloading" ? update.percent : null}
        />
      </div>
      <Group>
        <Row
          label="Better Search"
          description={
            <>
              {version ? `Version ${version}` : "Version"}
              {status && <span className="block text-zinc-400">{status}</span>}
            </>
          }
          error={update.kind === "error" ? update.message : null}
        >
          {update.kind === "available" ? (
            <ActionButton variant="primary" onClick={install}>
              <DownloadSimpleIcon size={14} />
              Update to {update.version}
            </ActionButton>
          ) : (
            update.kind !== "unavailable" && (
              <ActionButton disabled={busy} onClick={checkForUpdate}>
                <ArrowClockwiseIcon size={14} className={cn(update.kind === "checking" && "motion-safe:animate-spin")} />
                {update.kind === "checking" ? "Checking…" : "Check for updates"}
              </ActionButton>
            )
          )}
        </Row>
      </Group>
    </>
  );
}
