// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { cn } from "@/lib/utils";
import { MODE_LOOK } from "@/components/mode-pills";

/** What a file search offers when it finds little: the same text asked of
 *  the AI, or searched on the web. */
export type Fallback = "ai" | "web";
export const FALLBACKS: Fallback[] = ["ai", "web"];

/** A file search with fewer results than this gets the fallback rows. */
export const FALLBACK_BELOW = 4;

interface FallbackRowsProps {
  /** What was typed, as the rows quote it. */
  text: string;
  /** "Ask ChatGPT", or "Ask AI" with none chosen yet. */
  askLabel: string;
  /** Which row is highlighted, if any: an index into FALLBACKS. */
  active: number | null;
  onActiveChange: (index: number | null) => void;
  onPick: (fallback: Fallback) => void;
  /** A hairline above, under the file results. */
  bordered: boolean;
}

/** Rows under a file search that found little: "Ask AI '…'" and "Search the
 *  web for '…'", so neither shortcut has to be remembered. */
export function FallbackRows({ text, askLabel, active, onActiveChange, onPick, bordered }: FallbackRowsProps) {
  const labels: Record<Fallback, string> = {
    ai: askLabel,
    web: "Search the web for",
  };
  return (
    <div
      role="listbox"
      aria-label="Other ways to search"
      onMouseLeave={() => onActiveChange(null)}
      className={cn("flex flex-col p-1.5", bordered && "border-t border-white/[0.06]")}
    >
      {FALLBACKS.map((f, i) => {
        const { icon: Icon, color } = MODE_LOOK[f];
        const on = i === active;
        return (
          <div
            key={f}
            role="option"
            aria-selected={on}
            onMouseMove={() => !on && onActiveChange(i)}
            // Keep focus in the search box.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onPick(f)}
            className={cn(
              "flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-md px-2 text-[12px] leading-4 transition-colors duration-80",
              on ? "bg-white/10 text-white" : "text-zinc-300"
            )}
          >
            <Icon size={16} className={cn("shrink-0", color)} />
            <span className="min-w-0 truncate">
              {labels[f]} <span className={on ? "text-white" : "text-zinc-100"}>“{text}”</span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
