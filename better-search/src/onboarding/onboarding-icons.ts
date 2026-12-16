// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The icon above each first-run screen's heading. The shield, the plain X and the drive
// with a magnifier are drawn only for these screens (left out of nav-icons.tsx);
// the rest are shared with the settings pages.
import { navIcon } from "@/lib/nav-icon";

const files = import.meta.glob<string>(
  "../assets/icons/nav/{shield-check,x,drive-search,hard-drive,kind-images,check}.svg",
  { query: "?raw", import: "default", eager: true }
);

export const ShieldCheckIcon = navIcon(files, "shield-check");
export const XIcon = navIcon(files, "x");
export const DriveSearchIcon = navIcon(files, "drive-search");
export const HardDriveIcon = navIcon(files, "hard-drive");
export const ImagesIcon = navIcon(files, "kind-images");
export const CheckIcon = navIcon(files, "check");
