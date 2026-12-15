// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  CrossNavIcon,
  FolderNavIcon,
  FolderOpenNavIcon,
  HardDriveNavIcon,
  KIND_ICONS,
  RefreshNavIcon,
  TrashNavIcon,
} from "@/lib/nav-icons";
import { PlusIcon } from "@/lib/phosphor";
import { backend, BackendError, type IndexProgress, type IndexStatus } from "@/lib/backend";
import type { Settings } from "@/lib/settings";
import { deleteImageIndex, useImageIndex } from "@/lib/images";
import { diskSize, indexLocation, moveIndex, type Drive, type IndexLocation } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { ActionButton, Card, Row, Select, Switch, Tile } from "@/settings/controls";
import { keepOpenWhile } from "@/settings/keep-open";
import { StorageCard, type IndexLine } from "@/settings/storage-card";

type Save = (change: (s: Settings) => Settings) => Promise<string | null>;

/** A folder path as people read it: its name, and where it sits ("Home › OneDrive").
 *  The user's own folder (C:\Users\<name>) reads as Home. */
function folderParts(path: string): { name: string; where: string } {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("\\"), trimmed.lastIndexOf("/"));
  if (cut < 0) return { name: trimmed || path, where: "" }; // a drive, like D:
  const parent = trimmed.slice(0, cut);
  const home = /^[a-z]:[\\/]users[\\/][^\\/]+/i;
  let trail = parent.replace(home, "").split(/[\\/]/).filter(Boolean);
  if (trail.length > 3) trail = [trail[0], "…", ...trail.slice(-2)];
  if (home.test(parent)) trail.unshift("Home");
  return { name: trimmed.slice(cut + 1), where: trail.join(" › ") };
}

/** A folder row's label: the folder's name, its full path on hover, and an optional tag. */
function FolderLabel({ path, tag }: { path: string; tag?: string }) {
  return (
    <span title={path} className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{folderParts(path).name}</span>
      {tag && (
        <span className="shrink-0 rounded-full bg-white/[0.06] px-1.5 py-px text-[10px] leading-3.5 font-medium text-zinc-400">{tag}</span>
      )}
    </span>
  );
}

const isPath = (f: string) => /[\\/]/.test(f);

type RebuildState =
  | { kind: "idle"; message?: string }
  | { kind: "asking" } // UAC prompt is open
  | { kind: "indexing"; progress?: IndexProgress }
  | { kind: "error"; message: string };

const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

function timeAgo(unixSeconds: number) {
  const seconds = unixSeconds - Date.now() / 1000;
  const steps: [Intl.RelativeTimeFormatUnit, number][] = [
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];
  for (const [unit, size] of steps) {
    if (Math.abs(seconds) >= size) return relativeTime.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

/** In 1024s, like Explorer shows file sizes. */
function fileSize(bytes: number) {
  const units = ["bytes", "KB", "MB", "GB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: i < 2 ? 0 : 1 })} ${units[i]}`;
}

export function IndexingSection({ settings, save }: { settings: Settings; save: Save }) {
  const { indexing } = settings;
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [rebuild, setRebuild] = useState<RebuildState>({ kind: "idle" });
  const [drives, setDrives] = useState<Drive[] | null>(null);
  const [location, setLocation] = useState<IndexLocation | null>(null);
  // The exclusions the current index was built with, as far as this window
  // knows: changing them only shows once the index is rebuilt.
  const builtWith = useRef(JSON.stringify(indexing));
  const changed = JSON.stringify(indexing) !== builtWith.current;
  const latestIndexing = useRef(indexing);
  latestIndexing.current = indexing;

  const refreshStatus = useCallback(() => {
    indexLocation()
      .then(setLocation)
      .catch(() => {});
    return backend.status().then((s) => {
      setStatus(s);
      if (s.indexing) setRebuild((r) => (r.kind === "indexing" ? r : { kind: "indexing" }));
    });
  }, []);

  useEffect(() => {
    // The backend is started with the window; give it a moment if it's not up yet.
    refreshStatus().catch(() => setTimeout(() => refreshStatus().catch(() => {}), 800));
    invoke<Drive[]>("list_drives")
      .then(setDrives)
      .catch(() => setDrives([]));
  }, [refreshStatus]);

  useEffect(
    () =>
      backend.onEvent((e) => {
        if (e.type === "index_progress") setRebuild({ kind: "indexing", progress: e.progress });
        else if (e.type === "index_done") {
          setRebuild({ kind: "idle" });
          builtWith.current = JSON.stringify(latestIndexing.current);
          refreshStatus().catch(() => {});
        } else setRebuild({ kind: "error", message: e.code === "disk_full" ? DISK_FULL : e.error });
      }),
    [refreshStatus],
  );

  const startRebuild = async () => {
    setRebuild({ kind: "asking" });
    try {
      await keepOpenWhile(backend.reindex());
      setRebuild((r) => (r.kind === "asking" ? { kind: "indexing" } : r));
    } catch (err) {
      if (err instanceof BackendError && err.code === "admin_denied") {
        setRebuild({ kind: "idle", message: "Windows permission was declined, so the index wasn't rebuilt." });
      } else if (err instanceof BackendError && err.code === "busy") {
        setRebuild({ kind: "indexing" });
      } else if (err instanceof BackendError && err.code === "disk_full") {
        setRebuild({ kind: "error", message: DISK_FULL });
      } else {
        setRebuild({ kind: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }
  };

  const setIndexing = (change: Partial<Settings["indexing"]>) => save((s) => ({ ...s, indexing: { ...s.indexing, ...change } }));

  const busy = rebuild.kind === "asking" || rebuild.kind === "indexing";
  const included = (drives ?? []).filter((d) => d.ntfs && !indexing.excluded_drives.includes(d.letter));

  const reading = rebuild.kind === "indexing" ? rebuild.progress : undefined;
  const pct = reading && reading.total > 0 ? Math.min(100, Math.round((reading.done / reading.total) * 100)) : null;

  const indexLine: IndexLine = {
    busy,
    warn: changed && !busy,
    fraction: pct === null ? undefined : pct / 100,
    text: reading
      ? `${reading.phase === "reading" ? "Reading" : "Saving"} ${reading.drive}${pct === null ? "…" : ` ${pct}%`}`
      : rebuild.kind === "asking"
        ? "Waiting for permission…"
        : status === null
          ? "Reading the index…"
          : changed && !busy
            ? "Rebuild the index to apply your changes."
            : status.indexed_at === 0
              ? "Not indexed yet."
              : `${status.file_count.toLocaleString()} items, indexed ${timeAgo(status.indexed_at)}.`,
  };

  return (
    <>
      <StorageCard drives={included} index={indexLine} refreshKey={status?.indexed_at ?? 0} indexing={rebuild.kind === "indexing"} />

      <Card title="Index" aside={status && status.indexed_at > 0 ? `Built ${timeAgo(status.indexed_at)}` : null}>
        <Row
          icon={
            <Tile tone={busy ? "busy" : changed ? "warn" : undefined}>
              <RefreshNavIcon size={16} className={busy ? "motion-safe:animate-spin" : undefined} />
            </Tile>
          }
          label="Rebuild index"
          description={
            rebuild.kind === "asking" ? (
              "Waiting for permission…"
            ) : reading ? (
              <Progress fraction={pct === null ? null : pct / 100} text={indexLine.text} />
            ) : changed && !busy ? (
              // Search leaves out what's excluded straight away (helper's
              // exclusions); what's included again needs reading in.
              <span className="text-amber-300/90">
                Rebuild the index to apply your changes. What you excluded is already left out of results.
              </span>
            ) : (
              "Reads every drive's file list again, from scratch."
            )
          }
          error={rebuild.kind === "error" ? `Indexing failed: ${rebuild.message}` : rebuild.kind === "idle" ? rebuild.message : null}
        >
          <ActionButton variant={changed ? "primary" : "secondary"} disabled={busy} onClick={startRebuild}>
            {busy ? "Indexing…" : "Rebuild index"}
          </ActionButton>
        </Row>
        <IndexDrive location={location} drives={drives} busy={busy} onMoved={setLocation} />
      </Card>

      <Card title="Drives" aside={drives && drives.length > 0 ? `${included.length} of ${drives.length} indexed` : null}>
        {drives === null ? (
          <Row label="Finding drives…" />
        ) : drives.length === 0 ? (
          <Row label="No drives found" />
        ) : (
          drives.map((d) => {
            const on = d.ntfs && !indexing.excluded_drives.includes(d.letter);
            const used = d.total_bytes - d.free_bytes;
            return (
              <Row
                key={d.letter}
                icon={
                  <Tile tone={on ? "on" : undefined}>
                    <HardDriveNavIcon size={16} />
                  </Tile>
                }
                label={
                  <span className="flex items-baseline gap-1.5">
                    {d.label || "Local Disk"}
                    <span className="text-[11px] text-zinc-500">{d.letter}</span>
                  </span>
                }
                description={
                  d.ntfs ? (
                    <span className="flex items-center gap-2.5">
                      <span className="h-1 w-24 shrink-0 overflow-hidden rounded-full bg-white/[0.08]">
                        <span
                          className={cn("block h-full rounded-full transition-colors", on ? "bg-zinc-300" : "bg-zinc-600")}
                          style={{ width: `${d.total_bytes > 0 ? (used / d.total_bytes) * 100 : 0}%` }}
                        />
                      </span>
                      <span className="tabular-nums">
                        {diskSize(d.free_bytes)} free of {diskSize(d.total_bytes)}
                      </span>
                    </span>
                  ) : (
                    "Not NTFS, so it can't be indexed."
                  )
                }
              >
                <Switch
                  checked={on}
                  // At least one drive stays: there'd be nothing to search.
                  disabled={!d.ntfs || (on && included.length === 1)}
                  label={`Index ${d.letter}`}
                  onChange={(index) =>
                    setIndexing({
                      excluded_drives: index
                        ? indexing.excluded_drives.filter((x) => x !== d.letter)
                        : [...indexing.excluded_drives, d.letter],
                    })
                  }
                />
              </Row>
            );
          })
        )}
      </Card>

      <ExcludedFolders folders={indexing.excluded_folders} onChange={(excluded_folders) => setIndexing({ excluded_folders })} />

      <ImageIndexing settings={settings} save={save} />
    </>
  );
}

const DISK_FULL = "There isn't enough free space on the index's drive. Free some up, or keep the index on another drive.";

/** A slim progress bar with its text. No fraction: the total isn't known yet. */
function Progress({ fraction, text }: { fraction: number | null; text: string }) {
  return (
    <span className="flex items-center gap-2.5">
      <span className="relative h-1 w-24 shrink-0 overflow-hidden rounded-full bg-white/[0.08]">
        {fraction === null ? (
          <span className="absolute inset-y-0 w-1/3 rounded-full bg-sky-400 motion-safe:animate-pulse" />
        ) : (
          <span className="block h-full rounded-full bg-sky-400 transition-[width] duration-300" style={{ width: `${fraction * 100}%` }} />
        )}
      </span>
      <span className="truncate text-sky-300/90 tabular-nums">{text}</span>
    </span>
  );
}

/** Which drive the index file is kept on. It covers every drive either way. */
function IndexDrive({
  location,
  drives,
  busy,
  onMoved,
}: {
  location: IndexLocation | null;
  drives: Drive[] | null;
  busy: boolean;
  onMoved: (location: IndexLocation) => void;
}) {
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const move = async (drive: string) => {
    if (!location || drive === location.drive) return;
    setMoving(true);
    setError(null);
    try {
      onMoved(await moveIndex(drive));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMoving(false);
    }
  };

  const short = location !== null && location.free_bytes < location.needed_bytes;
  return (
    <Row
      icon={
        <Tile tone={short ? "warn" : undefined}>
          <FolderNavIcon size={16} />
        </Tile>
      }
      label={location ? <FolderLabel path={location.folder} tag="Index file" /> : "…"}
      description={
        location &&
        (short ? (
          <span className="text-amber-300/90">
            {location.drive} has {diskSize(location.free_bytes)} free. Rebuilding needs about {diskSize(location.needed_bytes)}.
          </span>
        ) : (
          `${folderParts(location.folder).where || location.drive} · ${diskSize(location.free_bytes)} free on ${location.drive}`
        ))
      }
      error={error}
    >
      {location && drives && !busy && !moving ? (
        <Select
          label="Drive for the index"
          value={location.drive}
          options={drives.map((d) => ({
            value: d.letter,
            label: `${d.letter}${d.letter === location.default_drive ? " (default)" : ""} · ${diskSize(d.free_bytes)} free`,
          }))}
          onChange={move}
        />
      ) : (
        <ActionButton disabled>{moving ? "Moving…" : (location?.drive ?? "…")}</ActionButton>
      )}
    </Row>
  );
}

function ExcludedFolders({ folders, onChange }: { folders: string[]; onChange: (folders: string[]) => Promise<string | null> }) {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const add = async (folder: string) => {
    const f = folder.trim();
    if (!f) return;
    if (folders.some((x) => x.toLowerCase() === f.toLowerCase())) {
      setError(`${f} is already excluded.`);
      return;
    }
    const err = await onChange([...folders, f]);
    setError(err);
    if (!err) setDraft("");
  };

  const browse = async () => {
    const picked = await keepOpenWhile(
      openDialog({ directory: true, multiple: false, title: "Choose a folder not to index" }).catch(() => null),
    );
    if (typeof picked === "string") add(picked);
  };

  return (
    <Card
      title="Excluded folders"
      aside={folders.length > 0 ? `${folders.length} of yours` : undefined}
    >
      {folders.map((f) => (
        <Row
          key={f}
          icon={
            <Tile>
              <FolderNavIcon size={16} />
            </Tile>
          }
          label={isPath(f) ? <FolderLabel path={f} /> : f}
          description={isPath(f) ? folderParts(f).where || undefined : "Every folder with this name"}
        >
          <ActionButton aria-label={`Stop excluding ${f}`} title="Remove" onClick={() => onChange(folders.filter((x) => x !== f))}>
            <CrossNavIcon size={14} />
          </ActionButton>
        </Row>
      ))}
      <Row
        label={
          <input
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value);
              setError(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && add(draft)}
            placeholder="D:\Archive or a folder name"
            aria-label="Folder to exclude"
            spellCheck={false}
            className="h-7 w-full rounded-md bg-white/[0.07] px-2.5 text-[11px] leading-4 text-white outline-hidden placeholder:text-zinc-500 focus:ring-1 focus:ring-[#6B97FF] focus:ring-inset"
          />
        }
        error={error}
      >
        <ActionButton onClick={browse}>
          <FolderOpenNavIcon size={14} />
          Browse
        </ActionButton>
        <ActionButton variant="primary" disabled={!draft.trim()} onClick={() => add(draft)}>
          <PlusIcon size={14} />
          Add
        </ActionButton>
      </Row>
      <BuiltInExclusions />
    </Card>
  );
}

/** A built-in exclusion path as people read it: the user's folder as Home, "*" as any. */
function readableRule(path: string) {
  const parts = path.split("\\");
  if (parts[0].toLowerCase() === "users" && parts[1] === "*") parts.splice(0, 2, "Home");
  return parts.map((p) => (p === "*" ? "any" : p)).join(" › ");
}

/** The folders the indexer always leaves out, asked of the backend so the list
 *  is the one it uses. Hidden if the backend can't say (an older helper). */
function BuiltInExclusions() {
  const [list, setList] = useState<{ names: string[]; paths: string[] } | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    backend
      .exclusions()
      .then(setList)
      .catch(() => setList(null));
  }, []);
  if (!list) return null;

  // Rust's "target" is skipped only next to a Cargo.toml (indexer/filter.go), so it isn't in the list.
  const names = [...list.names, "target (in Rust projects)"];
  return (
    <>
      <Row
        icon={
          <Tile>
            <FolderNavIcon size={16} />
          </Tile>
        }
        label="Always left out"
        description={`${names.length + list.paths.length} folders: caches, build output, package stores and Windows' own`}
      >
        <ActionButton aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide" : "Show"}
        </ActionButton>
      </Row>
      {open && (
        <div className="flex flex-col gap-3.5 px-3.5 py-3.5">
          <ExclusionGroup title="Any folder with these names" items={names} />
          <ExclusionGroup title="These folders" items={list.paths.map(readableRule)} />
        </div>
      )}
    </>
  );
}

function ExclusionGroup({ title, items }: { title: string; items: string[] }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[11px] leading-4 font-medium text-zinc-400">{title}</span>
      <ul className="flex flex-wrap gap-1.5">
        {items.map((item) => (
          <li key={item} className="rounded-md bg-white/[0.05] px-1.5 py-0.5 text-[11px] leading-4 text-zinc-300 ring-1 ring-white/[0.05] ring-inset">
            {item}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Reading the text in images (images.rs): on or off, which folders, how far
 *  along, and deleting what's stored when space is short. */
export function ImageIndexing({ settings, save }: { settings: Settings; save: Save }) {
  const [status, refresh] = useImageIndex();
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const enabled = settings.images.enabled;
  const progress = status?.progress;
  const stored = status?.stored;

  const setImages = async (change: Partial<Settings["images"]>) => {
    const err = await save((s) => ({ ...s, images: { ...s.images, ...change } }));
    setError(err);
    refresh();
  };

  // Changing the default folders makes the list the user's own.
  const setFolders = (folders: string[]) => setImages({ folders });
  const addFolder = async () => {
    const picked = await keepOpenWhile(
      openDialog({ directory: true, multiple: false, title: "Choose a folder whose images to read" }).catch(() => null),
    );
    if (typeof picked !== "string" || !status) return;
    if (status.folders.some((f) => f.toLowerCase() === picked.toLowerCase())) return;
    setFolders([...status.folders, picked]);
  };

  const remove = async () => {
    if (!confirming) return setConfirming(true);
    setDeleting(true);
    setError(null);
    try {
      await deleteImageIndex();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
    setDeleting(false);
    setConfirming(false);
    refresh();
  };

  const description = !enabled
    ? stored?.exists
      ? `Off: images aren't read or shown in results. Their text is kept (${fileSize(stored.bytes)}) until you delete it.`
      : `Reads the words in screenshots and photos with Windows' text recognition, so a search starting with ${settings.search.content_trigger} finds them.`
    : progress?.running
      ? progress.total > 0
        ? `Reading images… ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`
        : "Looking for new images…"
      : stored?.exists
        ? `${stored.images.toLocaleString()} images read, ${stored.with_text.toLocaleString()} with text · ${fileSize(stored.bytes)}`
        : "Starting…";

  const fraction = progress?.running && progress.total > 0 ? progress.done / progress.total : null;

  return (
    <Card title="Text in images" aside={stored?.exists ? `${fileSize(stored.bytes)} stored` : null}>
      <Row
        icon={
          <Tile tone={progress?.running ? "busy" : enabled ? "on" : undefined}>
            <KIND_ICONS.images size={16} />
          </Tile>
        }
        label="Index text in images"
        description={enabled && progress?.running ? <Progress fraction={fraction} text={description} /> : description}
        error={error ?? progress?.error ?? null}
      >
        <Switch checked={enabled} label="Index text in images" onChange={(on) => setImages({ enabled: on })} />
      </Row>

      {enabled &&
        status?.folders.map((f) => (
          <Row
            key={f}
            icon={
              <Tile>
                <FolderNavIcon size={16} />
              </Tile>
            }
            label={<FolderLabel path={f} tag={status.default_folders ? "Default" : undefined} />}
            description={folderParts(f).where || undefined}
          >
            <ActionButton
              aria-label={`Stop reading images in ${f}`}
              title="Remove"
              disabled={status.folders.length === 1}
              onClick={() => setFolders(status.folders.filter((x) => x !== f))}
            >
              <CrossNavIcon size={14} />
            </ActionButton>
          </Row>
        ))}
      {enabled && (
        <Row
          icon={
            <Tile>
              <FolderOpenNavIcon size={16} />
            </Tile>
          }
          label="Add a folder"
          description="Its images are read too, subfolders included."
        >
          {status && !status.default_folders && (
            <ActionButton onClick={() => setFolders([])}>
              <RefreshNavIcon size={14} />
              Use default folders
            </ActionButton>
          )}
          <ActionButton onClick={addFolder}>
            <FolderOpenNavIcon size={14} />
            Browse
          </ActionButton>
        </Row>
      )}

      <Row
        label="Delete image index"
        description={
          confirming
            ? "Click again to delete. Image indexing turns off; your images aren't touched."
            : stored?.exists
              ? `Frees ${fileSize(stored.bytes)} and turns image indexing off.`
              : "Nothing stored yet."
        }
      >
        {confirming && (
          <ActionButton onClick={() => setConfirming(false)} disabled={deleting}>
            Cancel
          </ActionButton>
        )}
        <ActionButton variant="danger" disabled={deleting || (!stored?.exists && !enabled)} onClick={remove}>
          <TrashNavIcon size={14} />
          {deleting ? "Deleting…" : "Delete"}
        </ActionButton>
      </Row>
    </Card>
  );
}
