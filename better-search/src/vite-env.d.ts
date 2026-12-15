// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Dev only: the first-run screen to open on (onboarding-window.tsx). */
  readonly VITE_ONBOARDING?: string;
}
