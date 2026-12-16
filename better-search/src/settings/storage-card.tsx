// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { backend, BackendError, type StorageKind, type StorageKindId } from "@/lib/backend";
import { FileNavIcon, KIND_ICONS, RefreshNavIcon, type NavIconProps } from "@/lib/nav-icons";
import { appFootprint, type Drive, type Footprint } from "@/lib/storage";
import { cn } from "@/lib/utils";

// The Indexing page's storage card: the indexed drives' used space as a
// dot-matrix bar split by kind of file, with the index's own state beneath.

const KINDS: { id: StorageKindId; label: string; color: string }[] = [
  { id: "apps", label: "Apps", color: "#60a5fa" },
  { id: "code", label: "Code", color: "#4ade80" },
  { id: "images", label: "Images", color: "#f472b6" },
  { id: "videos", label: "Videos", color: "#a78bfa" },
  { id: "documents", label: "Documents", color: "#22d3ee" },
  { id: "audio", label: "Audio", color: "#facc15" },
  { id: "system", label: "System", color: "#a1a1aa" },
  { id: "archives", label: "Archives", color: "#fb923c" },
  { id: "other", label: "Other", color: "#64748b" },
];

/** Better Search's own files, drawn first in the bar. */
const APP = { id: "app" as const, label: "Better Search", color: "#ef4444" };

type SegmentId = StorageKindId | "app";

/** The app's mark, in the current colour. */
function LogoIcon({ size = 14, ...props }: NavIconProps) {
  return (
    <svg viewBox="0.63 0.63 47.19 47.19" width={size} height={size} fill="currentColor" aria-hidden="true" {...props}>
      <path d="M31.5 4H38.5C41.54 4 44 6.46 44 9.5V16.5C44 19.54 41.54 22 38.5 22H31.5C28.46 22 26 19.54 26 16.5V9.5C26 6.46 28.46 4 31.5 4ZM9.5 26H16.5C19.54 26 22 28.46 22 31.5V38.5C22 41.54 19.54 44 16.5 44H9.5C6.46 44 4 41.54 4 38.5V31.5C4 28.46 6.46 26 9.5 26ZM9.5 4H16.5C19.54 4 22 6.46 22 9.5V16.5C22 19.54 19.54 22 16.5 22H9.5C6.46 22 4 19.54 4 16.5V9.5C4 6.46 6.46 4 9.5 4ZM44.45 35C44.45 40.22 40.22 44.45 35 44.45C29.78 44.45 25.55 40.22 25.55 35C25.55 29.78 29.78 25.55 35 25.55C40.22 25.55 44.45 29.78 44.45 35Z" />
    </svg>
  );
}

const iconOf = (id: SegmentId) => (id === "app" ? LogoIcon : KIND_ICONS[id]);

/** In 1024s, like Explorer. */
export function size(bytes: number) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (bytes >= 1024 && i < units.length - 1) {
    bytes /= 1024;
    i++;
  }
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: i < 2 ? 0 : 1, minimumFractionDigits: i < 2 ? 0 : 1 })} ${units[i]}`;
}

type Segment = {
  id: SegmentId;
  label: string;
  color: string;
  bytes: number;
  start: number;
  end: number;
  info?: StorageKind;
};

/** The least of the bar Better Search's stretch takes, so it can be seen and
 *  pointed at: its real share is a sliver. */
const APP_MIN = 0.008;

/** Better Search and the kinds as stretches of the bar (0–1 of the drives'
 *  capacity). Space the index can't account for (Windows' own, other kinds of
 *  drive data) is Other. */
function segments(kinds: StorageKind[], footprint: Footprint | null, used: number, capacity: number): Segment[] {
  const by = new Map(kinds.map((k) => [k.kind, k]));
  // The app's own files are in the index too: its programs under Apps, the
  // index under Code (.db). Count them once, as Better Search.
  const own: Partial<Record<StorageKindId, number>> = footprint ? { apps: footprint.app_bytes, code: footprint.index_bytes } : {};
  const bytesOf = (id: StorageKindId) => Math.max(0, (by.get(id)?.bytes ?? 0) - (own[id] ?? 0));
  const app = footprint ? footprint.app_bytes + footprint.index_bytes + footprint.data_bytes : 0;
  const known = KINDS.filter((k) => k.id !== "other").reduce((n, k) => n + bytesOf(k.id), 0);
  // Hard links are counted once per name, so the sum can pass the used space.
  const scale = known + app > used ? Math.max(0, used - app) / known : 1;
  const out: Segment[] = [];
  let at = 0;
  if (footprint) {
    at = capacity > 0 ? Math.max(app / capacity, APP_MIN) : 0;
    out.push({ ...APP, bytes: app, start: 0, end: at });
  }
  for (const k of KINDS) {
    const bytes = k.id === "other" ? Math.max(0, used - known * scale - app) : bytesOf(k.id) * scale;
    const start = at;
    at += capacity > 0 ? bytes / capacity : 0;
    out.push({ ...k, bytes, start, end: at, info: by.get(k.id) });
  }
  return out;
}

const CELL = 5; // dot pitch, px
const DOT = 3;
const PAD = 4;

/** Deterministic noise per dot, so the pattern doesn't jump on every draw. */
function noise(c: number, r: number, seed: number) {
  const x = Math.sin(c * 127.1 + r * 311.7 + seed * 74.7) * 43758.5453;
  return x - Math.floor(x);
}

function DotBar({
  segs,
  hover,
  onHover,
  filled,
}: {
  segs: Segment[] | null;
  hover: SegmentId | null;
  onHover: (id: SegmentId | null) => void;
  filled: number;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  // The shimmer's clock, kept outside React: a tick redraws only the dots it changes.
  const tick = useRef(0);
  const height = 76;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const cv = canvas.current;
    if (!cv || !width) return;
    const dpr = devicePixelRatio || 1;
    cv.width = width * dpr;
    cv.height = height * dpr;
    const g = cv.getContext("2d")!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, width, height);
    const cols = Math.floor((width - PAD * 2 + (CELL - DOT)) / CELL);
    const rows = Math.floor((height - PAD * 2 + (CELL - DOT)) / CELL);
    const ox = (width - (cols * CELL - (CELL - DOT))) / 2;
    const oy = (height - (rows * CELL - (CELL - DOT))) / 2;
    // Worked out once per change, not per frame: each column's segment and each dot's beat offset.
    const colSeg = Array.from({ length: cols }, (_, c) => {
      const f = (c + 0.5) / cols;
      return f <= filled ? segs?.find((s) => f >= s.start && f < s.end) : undefined;
    });
    const offset = new Float32Array(cols * rows);
    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) offset[c * rows + r] = noise(c, r, 9) * 40;

    // Each dot re-rolls on its own slow beat.
    const beatOf = (i: number, t: number) => Math.floor((t + offset[i]) / 40);
    const dot = (c: number, r: number, t: number, clear: boolean) => {
      const seg = colSeg[c];
      const n = noise(c, r, beatOf(c * rows + r, t));
      let alpha: number;
      if (!seg) alpha = 0.05 + n * 0.05;
      else {
        alpha = n < 0.1 ? 0.95 : 0.16 + n * 0.32;
        if (hover === seg.id) alpha = Math.min(1, alpha * 1.9 + 0.12);
        else if (hover) alpha *= 0.45;
      }
      const x = ox + c * CELL;
      const y = oy + r * CELL;
      // The 2px gap between dots leaves room to clear a 1px margin around one.
      if (clear) g.clearRect(x - 1, y - 1, DOT + 2, DOT + 2);
      g.fillStyle = seg ? seg.color : "#ffffff";
      g.globalAlpha = alpha;
      g.beginPath();
      g.roundRect(x, y, DOT, DOT, 0.6);
      g.fill();
    };

    for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) dot(c, r, tick.current, false);
    g.globalAlpha = 1;

    // A slow shimmer: a few dots change brightness at a time. About 1 in 40 per tick.
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      const t = ++tick.current;
      for (let c = 0; c < cols; c++)
        for (let r = 0; r < rows; r++) {
          const i = c * rows + r;
          if (beatOf(i, t) !== beatOf(i, t - 1)) dot(c, r, t, true);
        }
      g.globalAlpha = 1;
    }, 160);
    return () => clearInterval(id);
  }, [segs, hover, width, filled]);

  const pick = (e: React.MouseEvent) => {
    const box = e.currentTarget.getBoundingClientRect();
    const f = (e.clientX - box.left) / box.width;
    onHover(segs?.find((s) => f >= s.start && f < s.end && s.end > s.start)?.id ?? null);
  };

  return (
    <div
      ref={wrap}
      className="relative overflow-hidden rounded-[10px] bg-white/[0.015] ring-1 ring-white/[0.06]"
      style={{ height }}
      onMouseMove={pick}
      onMouseLeave={() => onHover(null)}
    >
      {/* A tinted, framed panel per kind, under its dots. */}
      {segs?.map((s) =>
        s.end > s.start && s.start < filled ? (
          <div
            key={s.id}
            className="absolute inset-y-0 transition-[box-shadow,background-color,opacity] duration-200"
            style={{
              left: `${s.start * 100}%`,
              width: `${(Math.min(s.end, filled) - s.start) * 100}%`,
              backgroundColor: `${s.color}${hover === s.id ? "2e" : "14"}`,
              boxShadow: `inset 0 0 0 1px ${s.color}${hover === s.id ? "d9" : "4d"}${hover === s.id ? `, 0 0 22px ${s.color}59` : ""}`,
              opacity: hover && hover !== s.id ? 0.55 : 1,
              borderRadius: s.start === 0 ? "10px 0 0 10px" : undefined,
              zIndex: hover === s.id ? 1 : 0,
            }}
          />
        ) : null,
      )}
      <canvas ref={canvas} className="pointer-events-none absolute inset-0 z-[2]" style={{ width: "100%", height }} />
    </div>
  );
}

export type IndexLine = {
  text: string;
  warn?: boolean;
  busy?: boolean;
  fraction?: number;
};

export function StorageCard({
  drives,
  index,
  refreshKey,
  indexing,
}: {
  /** The drives being indexed. */
  drives: Drive[];
  /** The index's state, shown under the bar. */
  index: IndexLine;
  /** Changes when the index has been rebuilt, to add up again; null until
   *  the index's state is known, so the page doesn't add up twice on opening. */
  refreshKey: number | null;
  indexing: boolean;
}) {
  const [kinds, setKinds] = useState<StorageKind[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [footprint, setFootprint] = useState<Footprint | null>(null);
  const [hover, setHover] = useState<SegmentId | null>(null);
  // The bar sweeps in from the left once per scan, when its sizes are in.
  const [filled, setFilled] = useState(0);
  const [sweep, setSweep] = useState(0);
  const swept = useRef(0);

  const capacity = drives.reduce((n, d) => n + d.total_bytes, 0);
  const used = drives.reduce((n, d) => n + d.total_bytes - d.free_bytes, 0);

  const scan = useCallback(() => {
    setLoading(true);
    setError(null);
    // Both together: one arriving after the other would change the bar mid-sweep.
    Promise.all([appFootprint().catch(() => null), backend.storage()])
      .then(([fp, k]) => {
        setFootprint(fp);
        setKinds(k);
        setSweep((n) => n + 1);
      })
      .catch((err) => {
        if (!(err instanceof BackendError && err.code === "busy")) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    if (!indexing && refreshKey !== null) scan();
  }, [scan, refreshKey, indexing]);

  const segs = useMemo(
    () => (kinds && capacity > 0 ? segments(kinds, footprint, used, capacity) : null),
    [kinds, footprint, used, capacity],
  );
  const total = segs?.[segs.length - 1].end ?? 0;
  const totalRef = useRef(total);
  totalRef.current = total;
  const ready = segs !== null;

  // Once per scan: sizes changing afterwards (the drives' free space moves as
  // files are written) redraw the bar in place rather than sweeping again.
  useEffect(() => {
    if (!ready || sweep === swept.current) return;
    swept.current = sweep;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return setFilled(1);
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / 900);
      setFilled((1 - (1 - t) ** 3) * Math.max(totalRef.current, 0.001));
      if (t < 1) raf = requestAnimationFrame(step);
      else setFilled(1);
    };
    setFilled(0);
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      setFilled(1);
    };
  }, [ready, sweep]);

  const hovered = segs?.find((s) => s.id === hover);
  const appSeg = segs?.find((s) => s.id === "app");
  // Other is partly space no file accounts for, so it isn't named as the biggest.
  const biggest = segs?.filter((s) => s.id !== "other" && s.id !== "app").reduce((a, b) => (b.bytes > a.bytes ? b : a));

  const detail = (s: Segment) =>
    s.id === "app"
      ? footprint
        ? `App ${size(footprint.app_bytes)}, index ${size(footprint.index_bytes)}, settings, logs and caches ${size(footprint.data_bytes)}.`
        : ""
      : s.id === "other"
        ? "Files of other kinds, and space Windows uses outside your files."
        : s.info && s.info.count > 0
          ? `${s.info.count.toLocaleString()} files. The largest is ${s.info.largest} at ${size(s.info.largest_bytes)}.`
          : "None found.";

  return (
    <section className="flex flex-col rounded-xl bg-[#0c0c0c] ring-1 ring-white/[0.07]">
      <div className="flex flex-col gap-4 p-4 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-baseline gap-1.5">
              <span className="text-[22px] leading-[22px] font-semibold tracking-tight text-white tabular-nums">{size(used)}</span>
              <span className="text-[12px] text-zinc-500">of {size(capacity)} used</span>
            </div>
            {/* What the pointer is on; otherwise what takes the most. */}
            <p className="mt-2 flex h-4 min-w-0 items-center gap-1.5 text-[11px] leading-4 text-zinc-500">
              {hovered ? (
                <KindLabel seg={hovered} rest={detail(hovered)} />
              ) : loading && !kinds ? (
                <span className="truncate">Adding up what's on your drives…</span>
              ) : error ? (
                <span className="truncate text-red-400">Couldn't add up the sizes: {error}</span>
              ) : biggest ? (
                <KindLabel seg={biggest} rest="takes the most space." />
              ) : (
                <span>Nothing indexed yet.</span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={scan}
            disabled={loading || indexing}
            className="flex shrink-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white disabled:pointer-events-none disabled:opacity-50"
          >
            <RefreshNavIcon size={14} className={cn(loading && "motion-safe:animate-spin")} />
            Rescan
          </button>
        </div>

        <DotBar segs={segs} hover={hover} onHover={setHover} filled={filled} />

        {/* Pulled out by the rows' own padding, so the icons line up with the bar's edge. */}
        <div className="-mx-1.5 -my-0.5 flex flex-col gap-0.5">
          <div className="grid grid-cols-3 gap-x-2 gap-y-0.5">
            {(segs?.filter((s) => s.id !== "app") ?? KINDS.map((k) => ({ ...k, bytes: 0, start: 0, end: 0 }) as Segment)).map((s) => {
              const Icon = iconOf(s.id);
              return (
                <div
                  key={s.id}
                  onMouseEnter={() => setHover(s.id)}
                  onMouseLeave={() => setHover(null)}
                  className={cn(
                    "flex h-7 items-center gap-2 rounded-md px-1.5 transition-colors",
                    hover === s.id ? "bg-white/[0.06]" : "hover:bg-white/[0.04]",
                  )}
                >
                  <Icon size={14} style={{ color: s.color }} className="shrink-0" />
                  <span className={cn("truncate text-[12px]", hover === s.id ? "text-white" : "text-zinc-300")}>{s.label}</span>
                  <span className="ml-auto shrink-0 text-[11px] text-zinc-500 tabular-nums">{segs ? size(s.bytes) : "—"}</span>
                </div>
              );
            })}
          </div>

          {/* Better Search's own share, under its mark. */}
          {appSeg && footprint && (
            <div
              onMouseEnter={() => setHover("app")}
              onMouseLeave={() => setHover(null)}
              className={cn(
                "flex h-7 items-center gap-2 rounded-md px-1.5 transition-colors",
                hover === "app" ? "bg-white/[0.06]" : "hover:bg-white/[0.04]",
              )}
            >
              <LogoIcon size={14} style={{ color: APP.color }} className="shrink-0" />
              <span className={cn("text-[12px]", hover === "app" ? "text-white" : "text-zinc-300")}>{APP.label}</span>
              <span className="min-w-0 truncate pl-1 text-[11px] text-zinc-500 tabular-nums">
                App {size(footprint.app_bytes)} · Index {size(footprint.index_bytes)} · Data {size(footprint.data_bytes)}
              </span>
              <span className="ml-auto shrink-0 text-[11px] text-zinc-500 tabular-nums">{size(appSeg.bytes)}</span>
            </div>
          )}
        </div>
      </div>

      {/* The index itself. */}
      <div className="flex min-h-11 items-center gap-2 border-t border-white/[0.06] px-4 py-3">
        <FileNavIcon
          size={14}
          className={cn(
            "shrink-0",
            index.busy ? "text-sky-400 motion-safe:animate-pulse" : index.warn ? "text-amber-400" : "text-emerald-400",
          )}
        />
        <span className={cn("min-w-0 flex-1 truncate text-[11px] leading-4", index.warn ? "text-amber-300/90" : "text-zinc-400")}>
          {index.text}
        </span>
        {index.fraction !== undefined && (
          <span className="h-1 w-20 shrink-0 overflow-hidden rounded-full bg-white/[0.08]">
            <span className="block h-full rounded-full bg-sky-400 transition-[width]" style={{ width: `${index.fraction * 100}%` }} />
          </span>
        )}
      </div>
    </section>
  );
}

function KindLabel({ seg, rest }: { seg: Segment; rest: string }) {
  const Icon = iconOf(seg.id);
  return (
    <>
      <Icon size={12} style={{ color: seg.color }} className="shrink-0" />
      <span className="shrink-0 text-zinc-200">{seg.label}</span>
      <span className="shrink-0 tabular-nums">{size(seg.bytes)}</span>
      <span className="truncate pl-1">{rest}</span>
    </>
  );
}
