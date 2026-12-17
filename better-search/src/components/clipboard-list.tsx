// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { fontWeights } from "@/lib/font-weight";
import { useShape } from "@/lib/shape-context";
import { iconOfName } from "@/lib/file-icons";
import type { ClipItem } from "@/lib/backend";
import { ClipboardTextIcon, PushPinIcon, TagIcon, TrashIcon } from "@/lib/phosphor";

/** What the active row's buttons do, and the keys that do the same. */
export type ClipAction = "pin" | "keywords" | "delete";

interface ClipboardListProps {
  clips: ClipItem[];
  activeIndex: number | null;
  onActiveIndexChange: (index: number | null) => void;
  /** A click (Enter) pastes it; Ctrl+click (Ctrl+C) only copies it. */
  onPick: (clip: ClipItem, copyOnly: boolean) => void;
  onAction: (clip: ClipItem, action: ClipAction) => void;
  /** The clip whose keywords are being typed in its row. */
  editingId: number | null;
  onKeywordsSubmit: (clip: ClipItem, keywords: string) => void;
  onKeywordsCancel: () => void;
  /** Why the last pin, keyword change or delete failed, on its row. */
  rowError: { id: number; message: string } | null;
  /** CSS pixels; the list scrolls beyond it. */
  maxHeight: number;
  /** The list was scrolled to within a few rows of its end (or doesn't
   *  fill its height): time for the next page. */
  onNearEnd: () => void;
}

/** How close to the end, in CSS pixels (about three rows), the next page is
 *  asked for. */
const NEAR_END = 108;

const fileName = (path: string) => path.split(/[\\/]/).pop() || path;

/** The keys under the list, on one line. */
const KEYS = [
  ["Enter", "paste"],
  ["Ctrl+C", "copy"],
  ["Ctrl+P", "pin"],
  ["Ctrl+K", "keywords"],
  ["Ctrl+D", "delete"],
] as const;

/** "now", "5 min ago", "3 h ago", "yesterday", "12 Mar". */
function ago(ms: number) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 2 * 86400) return "yesterday";
  return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** The history under the bar in Clipboard mode, newest first, pinned clips
 *  above. */
export function ClipboardList({
  clips,
  activeIndex,
  onActiveIndexChange,
  onPick,
  onAction,
  editingId,
  onKeywordsSubmit,
  onKeywordsCancel,
  rowError,
  maxHeight,
  onNearEnd,
}: ClipboardListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeIndex === null) return;
    listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  const checkNearEnd = () => {
    const el = listRef.current;
    if (el && el.scrollTop + el.clientHeight >= el.scrollHeight - NEAR_END) onNearEnd();
  };
  // A page that doesn't fill a tall window can't be scrolled to ask for more.
  useEffect(checkNearEnd, [clips.length, maxHeight]);

  return (
    <>
      <div
        ref={listRef}
        role="listbox"
        aria-label="Clipboard history"
        onMouseLeave={() => editingId === null && onActiveIndexChange(null)}
        onScroll={checkNearEnd}
        className="flex flex-col overflow-y-auto p-1.5"
        style={{ maxHeight }}
      >
        {clips.map((clip, i) => (
          <ClipRow
            key={clip.id}
            clip={clip}
            index={i}
            active={i === activeIndex}
            onHover={() => i !== activeIndex && editingId === null && onActiveIndexChange(i)}
            onPick={onPick}
            onAction={onAction}
            editing={clip.id === editingId}
            onKeywordsSubmit={onKeywordsSubmit}
            onKeywordsCancel={onKeywordsCancel}
            error={rowError?.id === clip.id ? rowError.message : null}
          />
        ))}
      </div>
      <div className="flex items-center gap-x-2.5 overflow-hidden border-t border-white/[0.06] px-3 py-2 text-[10px] leading-3 whitespace-nowrap text-zinc-500">
        {KEYS.map(([keys, what]) => (
          <span key={what}>
            <kbd className="rounded-[4px] bg-white/[0.07] px-1 py-px font-sans text-zinc-300">{keys}</kbd> {what}
          </span>
        ))}
      </div>
    </>
  );
}

function ClipRow({
  clip,
  index,
  active,
  onHover,
  onPick,
  onAction,
  editing,
  onKeywordsSubmit,
  onKeywordsCancel,
  error,
}: {
  clip: ClipItem;
  index: number;
  active: boolean;
  onHover: () => void;
  onPick: (clip: ClipItem, copyOnly: boolean) => void;
  onAction: (clip: ClipItem, action: ClipAction) => void;
  editing: boolean;
  onKeywordsSubmit: (clip: ClipItem, keywords: string) => void;
  onKeywordsCancel: () => void;
  error: string | null;
}) {
  const shape = useShape();
  const files = clip.kind === "files" ? clip.preview.split("\n").filter(Boolean) : [];
  const title = files.length ? files.map(fileName).join(", ") : clip.preview;
  const FileKindIcon = files.length ? iconOfName(fileName(files[0])) : null;
  const details = [
    clip.pinned ? "Pinned" : null,
    ago(clip.used),
    files.length
      ? files.length === 1
        ? files[0]
        : `${clip.lines} files`
      : clip.lines > 1
        ? `${clip.lines} lines`
        : `${clip.chars.toLocaleString()} ${clip.chars === 1 ? "character" : "characters"}`,
  ].filter(Boolean);

  return (
    <div
      data-index={index}
      role="option"
      aria-selected={active}
      onMouseMove={onHover}
      onMouseDown={(e) => !editing && e.preventDefault()}
      onClick={(e) => !editing && onPick(clip, e.ctrlKey)}
      className={cn(
        shape.bg,
        "flex h-9 shrink-0 cursor-pointer items-center gap-2 px-2 transition-colors duration-80",
        active && "bg-white/10"
      )}
    >
      {FileKindIcon ? (
        <FileKindIcon.Icon size={18} weight="duotone" color={FileKindIcon.color} className="shrink-0" />
      ) : (
        <ClipboardTextIcon size={18} className="shrink-0 text-amber-400" />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn("truncate text-[12px] leading-4 transition-colors duration-80", active ? "text-white" : "text-zinc-200")}
          style={{ fontVariationSettings: fontWeights.semibold }}
        >
          {title}
        </span>
        {editing ? (
          <KeywordsField clip={clip} onSubmit={onKeywordsSubmit} onCancel={onKeywordsCancel} />
        ) : error ? (
          <span role="alert" className="truncate text-[10px] leading-3 text-red-400">
            {error}
          </span>
        ) : (
          <span className="flex min-w-0 items-center gap-1.5 text-[10px] leading-3 text-zinc-500">
            {clip.keywords && (
              <span className="flex shrink-0 items-center gap-0.5 text-amber-300/80">
                <TagIcon size={9} />
                {clip.keywords}
              </span>
            )}
            <span className="truncate">{details.join(" · ")}</span>
          </span>
        )}
      </div>
      {clip.pinned && !active && <PushPinIcon size={13} weight="fill" className="shrink-0 text-amber-400" />}
      {active && !editing && (
        <div className="flex shrink-0 items-center gap-0.5 motion-safe:animate-fade-in">
          <ActionButton
            label={clip.pinned ? "Unpin (Ctrl + P)" : "Pin (Ctrl + P)"}
            on={clip.pinned}
            onClick={() => onAction(clip, "pin")}
          >
            <PushPinIcon size={14} weight={clip.pinned ? "fill" : "regular"} />
          </ActionButton>
          <ActionButton label="Keywords (Ctrl + K)" onClick={() => onAction(clip, "keywords")}>
            <TagIcon size={14} />
          </ActionButton>
          <ActionButton label="Delete (Ctrl + D)" danger onClick={() => onAction(clip, "delete")}>
            <TrashIcon size={14} />
          </ActionButton>
        </div>
      )}
    </div>
  );
}

function ActionButton({
  label,
  on = false,
  danger = false,
  onClick,
  children,
}: {
  label: string;
  on?: boolean;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const shape = useShape();
  return (
    <button
      type="button"
      // The keyboard stays in the search box: Ctrl+P, K and D reach these.
      tabIndex={-1}
      aria-label={label}
      title={label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        shape.bg,
        "flex size-6 items-center justify-center transition-colors duration-80",
        on
          ? "text-amber-300 hover:bg-white/10"
          : danger
            ? "text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
            : "text-zinc-400 hover:bg-white/10 hover:text-white"
      )}
    >
      {children}
    </button>
  );
}

/** The clip's keywords, editable in its row: Enter saves them (empty clears
 *  them), Escape or clicking away leaves them as they were. */
function KeywordsField({
  clip,
  onSubmit,
  onCancel,
}: {
  clip: ClipItem;
  onSubmit: (clip: ClipItem, keywords: string) => void;
  onCancel: () => void;
}) {
  const shape = useShape();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(clip.keywords);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <input
      ref={inputRef}
      data-keywords
      value={value}
      maxLength={200}
      spellCheck={false}
      placeholder="words to find it by, like “wifi password”"
      aria-label="Keywords for this clip"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onSubmit(clip, value.trim());
        } else if (e.key === "Escape") {
          // Not the window's Escape, which hides it.
          e.preventDefault();
          onCancel();
        }
      }}
      onBlur={onCancel}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        shape.bg,
        "-mx-1 h-3.5 min-w-0 bg-white/10 px-1 text-[10px] leading-3 text-white outline-none select-text placeholder:text-zinc-500"
      )}
    />
  );
}
