// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The settings pages' icons: the app's own two-tone solid icons, in
// src/assets/icons/nav. How they're drawn, and the script that builds them, is
// in ICONS.md. The few the search window draws live in window-icons.ts, so the
// search window, loaded all the time, doesn't hold the rest; they're
// re-exported here for the settings pages.
import { navIcon } from "@/lib/nav-icon";

export type { NavIcon, NavIconProps } from "@/lib/nav-icon";
export { CheckNavIcon, ClipboardNavIcon, GearNavIcon, RamNavIcon, RefreshNavIcon } from "@/lib/window-icons";

const files = import.meta.glob<string>(
  ["../assets/icons/nav/*.svg", "!../assets/icons/nav/{gear,ram,check,clipboard,refresh}.svg"],
  { query: "?raw", import: "default", eager: true }
);

const icon = (name: string) => navIcon(files, name);

export const HouseNavIcon = icon("house");
export const HardDriveNavIcon = icon("hard-drive");
export const MagnifierNavIcon = icon("magnifier");
export const GlobeNavIcon = icon("globe");
export const TerminalNavIcon = icon("terminal");
export const KeyNavIcon = icon("key");
export const WrenchNavIcon = icon("wrench");
export const InfoNavIcon = icon("info");
export const UpdateNavIcon = icon("update");
export const PowerNavIcon = icon("power");
export const FileNavIcon = icon("file");
export const SnapNavIcon = icon("snap");
export const FileSearchNavIcon = icon("file-search");
export const AskNavIcon = icon("ask");
export const CalculatorNavIcon = icon("calculator");
export const LinkNavIcon = icon("link");
export const StopwatchNavIcon = icon("stopwatch");
export const LockNavIcon = icon("lock");
export const ArrowOutNavIcon = icon("arrow-out");
export const ErrorNavIcon = icon("error");
export const WarnNavIcon = icon("warn");
export const EnterNavIcon = icon("enter");
export const FolderOpenNavIcon = icon("folder-open");
export const EyeNavIcon = icon("eye");
export const ClearNavIcon = icon("clear");
export const HistoryNavIcon = icon("history");
export const TrashNavIcon = icon("trash");
export const ResetNavIcon = icon("reset");
export const MinusNavIcon = icon("minus");
export const PlusNavIcon = icon("plus");
export const ResizeNavIcon = icon("resize");
export const FolderNavIcon = icon("folder");
export const CrossNavIcon = icon("cross");

// The Indexing page's file kinds, in the same style, each shown in its own colour.
export const KIND_ICONS = {
  apps: icon("kind-apps"),
  documents: icon("kind-documents"),
  images: icon("kind-images"),
  videos: icon("kind-videos"),
  audio: icon("kind-audio"),
  code: icon("kind-code"),
  archives: icon("kind-archives"),
  system: icon("kind-system"),
  other: icon("kind-other"),
} as const;
