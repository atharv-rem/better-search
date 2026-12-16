// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { cn } from "@/lib/utils";
import { fontWeights } from "@/lib/font-weight";
import type { NavIcon } from "@/lib/nav-icon";
import { AskNavIcon, FileSearchNavIcon, GlobeNavIcon, MagnifierNavIcon } from "@/lib/window-icons";

/** What the bar searches. Files is the default and always first; Tab moves
 *  along the rest in this order. */
export type SearchMode = "files" | "web" | "inside" | "ai";
export const SEARCH_MODES: SearchMode[] = ["files", "web", "inside", "ai"];

/** Each mode's icon and colour: the icon is always in it, the chosen pill is
 *  tinted with it too. Web, inside files and AI keep the colours their hints had. */
const LOOK: Record<SearchMode, { icon: NavIcon; color: string; active: string }> = {
  files: { icon: MagnifierNavIcon, color: "text-sky-400", active: "bg-sky-950 text-sky-200 ring-sky-400/45" },
  web: { icon: GlobeNavIcon, color: "text-red-400", active: "bg-red-950 text-red-200 ring-red-400/45" },
  inside: {
    icon: FileSearchNavIcon,
    color: "text-emerald-400",
    active: "bg-emerald-950 text-emerald-200 ring-emerald-400/45",
  },
  ai: { icon: AskNavIcon, color: "text-violet-400", active: "bg-violet-950 text-violet-200 ring-violet-400/45" },
};

interface ModePillsProps {
  mode: SearchMode;
  onSelect: (mode: SearchMode) => void;
}

export function ModePills({ mode, onSelect }: ModePillsProps) {
  const labels: Record<SearchMode, string> = {
    files: "Files",
    web: "Web",
    inside: "Inside files",
    ai: "Ask AI",
  };
  return (
    // p-0.5 leaves room for the pills' ring, which overflow would clip.
    <div role="radiogroup" aria-label="Search in" className="mt-1.5 flex items-center gap-1.5 p-0.5">
      {SEARCH_MODES.map((m) => {
        const { icon: Icon, color, active } = LOOK[m];
        const on = m === mode;
        return (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={on}
            // Keep focus in the search box.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onSelect(m)}
            className={cn(
              "flex shrink-0 items-center gap-1.5 rounded-lg px-2 py-1 text-[11px] leading-3.5 ring-1 transition-colors duration-80",
              on ? active : "bg-black text-zinc-400 ring-white/10 hover:bg-zinc-900 hover:text-zinc-200"
            )}
            // No inline box-shadow: the ring is one.
            style={{ fontVariationSettings: fontWeights.semibold }}
          >
            <Icon size={13} className={cn("shrink-0", color)} />
            {labels[m]}
          </button>
        );
      })}
    </div>
  );
}
