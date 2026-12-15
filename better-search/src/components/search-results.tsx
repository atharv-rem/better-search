// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { startDrag } from "@crabnebula/tauri-plugin-drag";
import { cn } from "@/lib/utils";
import { fontWeights } from "@/lib/font-weight";
import { useShape } from "@/lib/shape-context";
import { useFluidHover, useRegisterFluidHoverItem } from "@/hooks/use-fluid-hover";
import { FluidHoverHighlight } from "@/components/fluid-hover-highlight";
import type { SearchResult } from "@/lib/backend";
import { FileIcon } from "@/components/file-icon";
import { PencilSimpleIcon, TrashIcon } from "@/lib/phosphor";

/** The buttons at the end of the active row, in the order ArrowRight walks
 *  them. Apps have none: they're Start menu entries, not files. */
export const ROW_ACTIONS = ["rename", "delete"] as const;
export type RowAction = (typeof ROW_ACTIONS)[number];

interface SearchResultsProps {
  results: SearchResult[];
  /** Highlighted row, driven by the keyboard (ArrowUp/Down) or the pointer. */
  activeIndex: number | null;
  onActiveIndexChange: (index: number | null) => void;
  onOpen: (result: SearchResult, reveal: boolean) => void;
  /** The active row's button the keyboard is on (ArrowRight/Left), if any. */
  actionIndex: number | null;
  /** A button clicked, or Enter on the one the keyboard is on. */
  onAction: (result: SearchResult, action: RowAction) => void;
  /** The result whose name is being edited in its row. */
  renamingId: number | null;
  onRenameSubmit: (result: SearchResult, name: string) => void;
  onRenameCancel: () => void;
  /** ArrowLeft/Escape (back to the row) or ArrowRight (on to Delete) out of
   *  the name box, without renaming. */
  onRenameLeave: (to: "row" | "delete") => void;
  /** Shown in place of a row's folder: why a rename or delete failed. */
  rowError: { id: number; message: string } | null;
  /** CSS pixels; the list scrolls beyond it. */
  maxHeight: number;
}

/** The folder part of a path, trimmed to its last two folders, e.g. Documents\Resumes. */
export function parentOf(path: string) {
  const i = path.lastIndexOf("\\", path.length - 2);
  const parent = i <= 2 ? path.slice(0, i + 1) : path.slice(0, i);
  const parts = parent.split("\\").filter(Boolean);
  if (parts.length <= 2) return parent;
  return parts.slice(-2).join("\\");
}

/** Rows drawn at first, and added each time the list nears its end. The
 *  results setting goes up to 500, and every row is an icon, two lines of
 *  text and a hover target to measure. */
const ROWS_PER_PAGE = 100;

/** Px from the bottom of what's drawn at which scrolling draws more. */
const DRAW_AHEAD_PX = 200;

export function SearchResults({
  results,
  activeIndex,
  onActiveIndexChange,
  onOpen,
  actionIndex,
  onAction,
  renamingId,
  onRenameSubmit,
  onRenameCancel,
  onRenameLeave,
  rowError,
  maxHeight,
}: SearchResultsProps) {
  const shape = useShape();
  const listRef = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(listRef);
  const { handlers, registerItem } = hover;

  // New results start from the top again. Rows only ever get added until
  // then, so the hover never loses a row it measured.
  const [drawn, setDrawn] = useState({ results, count: ROWS_PER_PAGE });
  const count = drawn.results === results ? drawn.count : ROWS_PER_PAGE;
  const drawMore = (atLeast = 0) => {
    const next = Math.min(results.length, Math.max(count + ROWS_PER_PAGE, atLeast));
    if (next > count) setDrawn({ results, count: next });
  };
  // The keyboard can move past what's drawn (ArrowUp from the top wraps to
  // the last row).
  if (activeIndex !== null && activeIndex >= count - 1 && count < results.length) {
    drawMore(activeIndex + ROWS_PER_PAGE);
  }

  // One-way only: the parent's selection drives the highlight, and the hook
  // reports rows the pointer moves onto. Writing the selection back into the
  // hook looped forever with the pointer resting on the list: new results
  // reset the selection, the hook re-picked the row under the pointer, and
  // so on. The hook also re-picks after re-measuring rows, so only report
  // what follows an actual mouse move.
  const lastPointerMove = useRef(0);
  useEffect(() => {
    if (hover.activeIndex === null || performance.now() - lastPointerMove.current > 100) return;
    onActiveIndexChange(hover.activeIndex);
  }, [hover.activeIndex, onActiveIndexChange]);

  // New results (another query, or a type filter) fade in rather than swap in
  // place. Opacity only: the list's size is the window's to change.
  useEffect(() => {
    const list = listRef.current;
    if (!list || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    list.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
  }, [results]);

  useEffect(() => {
    if (activeIndex === null) return;
    listRef.current
      ?.querySelector(`[data-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex]);

  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label="Search results"
      onMouseEnter={handlers.onMouseEnter}
      onMouseMove={(e) => {
        lastPointerMove.current = performance.now();
        handlers.onMouseMove(e);
      }}
      onClick={handlers.onClick}
      onScroll={(e) => {
        const list = e.currentTarget;
        if (list.scrollTop + list.clientHeight >= list.scrollHeight - DRAW_AHEAD_PX) drawMore();
      }}
      className="relative flex flex-col overflow-y-auto p-1.5"
      style={{ maxHeight }}
    >
      <FluidHoverHighlight hover={{ ...hover, activeIndex }} className={cn(shape.bg, "bg-white/10")} />
      {results.slice(0, count).map((r, i) => (
        <ResultRow
          key={r.id}
          result={r}
          index={i}
          active={i === activeIndex}
          registerItem={registerItem}
          onOpen={onOpen}
          actionIndex={i === activeIndex ? actionIndex : null}
          onAction={onAction}
          renaming={r.id === renamingId}
          onRenameSubmit={onRenameSubmit}
          onRenameCancel={onRenameCancel}
          onRenameLeave={onRenameLeave}
          error={rowError?.id === r.id ? rowError.message : null}
        />
      ))}
    </div>
  );
}

interface ResultRowProps {
  result: SearchResult;
  index: number;
  active: boolean;
  registerItem: (index: number, element: HTMLElement | null) => void;
  onOpen: (result: SearchResult, reveal: boolean) => void;
  actionIndex: number | null;
  onAction: (result: SearchResult, action: RowAction) => void;
  renaming: boolean;
  onRenameSubmit: (result: SearchResult, name: string) => void;
  onRenameCancel: () => void;
  onRenameLeave: (to: "row" | "delete") => void;
  error: string | null;
}

/** Px the pointer moves with the button held before a press becomes a drag,
 *  so a slightly shaky click still opens the file. */
const DRAG_THRESHOLD_PX = 6;

/** The file's Windows icon as a PNG data: URL, the image the cursor carries
 *  while dragging. Empty when Windows has none: the drag still happens, with
 *  only the cursor. */
async function dragImage(path: string) {
  try {
    const buffer = await invoke<ArrayBuffer>("file_icon", { path });
    if (!buffer.byteLength) return "";
    const blob = new Blob([buffer], { type: "image/png" });
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  } catch {
    return "";
  }
}

/** Drags a file or folder out of the search onto another app (an upload box,
 *  a mail, Explorer), as a copy: the same as dragging it from Explorer. The
 *  drag is Windows' own, which the webview can't start for a real file. The
 *  search may close mid-drag if the app under the cursor takes focus; the
 *  drag carries on without it. */
function useDragOut(result: SearchResult) {
  // Set once a press has turned into a drag, so the click that ends it
  // doesn't open the file too.
  const dragged = useRef(false);

  const onPointerDown = (e: React.PointerEvent) => {
    dragged.current = false;
    // Apps are "shell:AppsFolder\…" addresses, not files to hand over.
    if (e.button !== 0 || result.type === "app") return;
    const startX = e.clientX;
    const startY = e.clientY;
    // Asked for now, so it's usually ready by the time the pointer has moved.
    const icon = dragImage(result.path);

    const stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
    const onMove = (ev: PointerEvent) => {
      if (!(ev.buttons & 1)) return stop();
      if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_THRESHOLD_PX) return;
      stop();
      dragged.current = true;
      icon
        .then((image) => startDrag({ item: [result.path], icon: image, mode: "copy" }))
        .catch((err) => console.error("Couldn't drag the file:", err));
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  };

  return { dragged, onPointerDown };
}

function ResultRow({
  result,
  index,
  active,
  registerItem,
  onOpen,
  actionIndex,
  onAction,
  renaming,
  onRenameSubmit,
  onRenameCancel,
  onRenameLeave,
  error,
}: ResultRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  useRegisterFluidHoverItem(registerItem, index, ref);
  const { dragged, onPointerDown } = useDragOut(result);
  // Kept while renaming: the lit pencil shows where the keyboard is.
  const showActions = active && result.type !== "app";

  return (
    <div
      ref={ref}
      data-index={index}
      role="option"
      aria-selected={active}
      title={result.path}
      onPointerDown={onPointerDown}
      onClick={(e) => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        onOpen(result, e.ctrlKey);
      }}
      className="relative flex h-9 shrink-0 cursor-pointer items-center gap-2 px-2"
    >
      <FileIcon result={result} size={18} />
      <div className="flex min-w-0 flex-1 flex-col">
        {renaming ? (
          <RenameField result={result} onSubmit={onRenameSubmit} onCancel={onRenameCancel} onLeave={onRenameLeave} />
        ) : (
          <span
            className={cn("truncate text-[12px] leading-4 transition-colors duration-80", active ? "text-white" : "text-zinc-200")}
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            {result.name.replace(/\.lnk$/i, "")}
          </span>
        )}
        {error ? (
          <span role="alert" className="truncate text-[10px] leading-3 text-red-400">
            {error}
          </span>
        ) : (
          <span className="truncate text-[10px] leading-3 text-zinc-500">
            {result.type === "app" ? "App" : parentOf(result.path)}
          </span>
        )}
      </div>
      {showActions && (
        <div className="flex shrink-0 items-center gap-0.5 motion-safe:animate-fade-in">
          {ROW_ACTIONS.map((action, i) => (
            <RowActionButton
              key={action}
              action={action}
              focused={actionIndex === i}
              onClick={() => onAction(result, action)}
            />
          ))}
        </div>
      )}
    </div>
  );
}

const ACTION_LABELS: Record<RowAction, string> = { rename: "Rename", delete: "Move to Recycle Bin" };

function RowActionButton({ action, focused, onClick }: { action: RowAction; focused: boolean; onClick: () => void }) {
  const shape = useShape();
  const Icon = action === "rename" ? PencilSimpleIcon : TrashIcon;
  const danger = action === "delete";
  return (
    <button
      type="button"
      // The keyboard stays in the search box: ArrowRight/Left reach these.
      tabIndex={-1}
      aria-label={ACTION_LABELS[action]}
      title={ACTION_LABELS[action]}
      onMouseDown={(e) => e.preventDefault()}
      // Not a press on the row: no drag, and no opening the file.
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className={cn(
        shape.bg,
        "flex size-6 items-center justify-center transition-colors duration-80",
        focused
          ? danger
            ? "bg-red-500/20 text-red-300"
            : "bg-white/15 text-white"
          : danger
            ? "text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
            : "text-zinc-400 hover:bg-white/10 hover:text-white"
      )}
    >
      <Icon size={14} />
    </button>
  );
}

/** The name, editable in place, opened by moving onto Rename. Starts with
 *  the part before the extension selected, as Explorer does, so typing
 *  replaces it. Enter renames. ArrowRight at the end of the text (or before
 *  anything's been changed) goes on to Delete, ArrowLeft at its start back to
 *  the row, as does Escape; none of them rename, nor does clicking away. */
function RenameField({
  result,
  onSubmit,
  onCancel,
  onLeave,
}: {
  result: SearchResult;
  onSubmit: (result: SearchResult, name: string) => void;
  onCancel: () => void;
  onLeave: (to: "row" | "delete") => void;
}) {
  const shape = useShape();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(result.name);
  const dot = result.type === "file" ? result.name.lastIndexOf(".") : -1;
  const initialEnd = dot > 0 ? dot : result.name.length;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(0, initialEnd);
  }, [result, initialEnd]);

  return (
    <input
      ref={inputRef}
      data-rename
      value={name}
      spellCheck={false}
      aria-label={`New name for ${result.name}`}
      onChange={(e) => setName(e.target.value)}
      onKeyDown={(e) => {
        const input = e.currentTarget;
        const { selectionStart: from, selectionEnd: to } = input;
        // As it opened: nothing typed, the selection not moved.
        const untouched = name === result.name && from === 0 && to === initialEnd;
        const plain = !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey;
        if (e.key === "Enter") {
          e.preventDefault();
          onSubmit(result, name.trim());
        } else if (e.key === "Escape") {
          // Not the window's Escape, which hides it.
          e.preventDefault();
          onLeave("row");
        } else if (e.key === "ArrowRight" && plain && (untouched || (from === name.length && to === name.length))) {
          e.preventDefault();
          onLeave("delete");
        } else if (e.key === "ArrowLeft" && plain && (untouched || (from === 0 && to === 0))) {
          e.preventDefault();
          onLeave("row");
        }
      }}
      onBlur={onCancel}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        shape.bg,
        "-mx-1 h-4 min-w-0 bg-white/10 px-1 text-[12px] leading-4 text-white outline-none select-text"
      )}
      style={{ fontVariationSettings: fontWeights.semibold }}
    />
  );
}
