// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The icons the search window draws, and only those: it stays loaded in the
// background, so it doesn't hold the settings pages' icons. Adding one here?
// Add its name to the glob below, and to the list nav-icons.tsx leaves out.
import { navIcon } from "@/lib/nav-icon";

const files = import.meta.glob<string>("../assets/icons/nav/{gear,ram,check,clipboard,refresh,magnifier,globe,file-search,ai-art,plus,x,globe-search}.svg", {
  query: "?raw",
  import: "default",
  eager: true,
});

export const GearNavIcon = navIcon(files, "gear");
export const RamNavIcon = navIcon(files, "ram");
export const CheckNavIcon = navIcon(files, "check");
export const ClipboardNavIcon = navIcon(files, "clipboard");
export const RefreshNavIcon = navIcon(files, "refresh");
// The mode pills under the bar.
export const MagnifierNavIcon = navIcon(files, "magnifier");
export const GlobeNavIcon = navIcon(files, "globe");
export const FileSearchNavIcon = navIcon(files, "file-search");
// The AI mode: a picture with a sparkle.
export const AskNavIcon = navIcon(files, "ai-art");
// Attaching files to a question for ChatGPT.
export const PlusNavIcon = navIcon(files, "plus");
export const XNavIcon = navIcon(files, "x");
// The default browser and a custom search URL: searching the web.
export const GlobeSearchNavIcon = navIcon(files, "globe-search");
