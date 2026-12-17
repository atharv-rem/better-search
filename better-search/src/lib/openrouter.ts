// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { KeyStatus } from "@/lib/web-search";

// Sign in with OpenRouter (openrouter.rs): OpenRouter makes a key for Better
// Search on the user's account, and it's saved like a pasted one. The key
// stays in the shell: pages see its last four characters, and a link to it on
// OpenRouter by its hash.

const CANCELLED = "Sign-in cancelled.";

export function useOpenRouterSignIn() {
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /** Resolves with the saved key's status, or null when it didn't happen
   *  (the reason is in `error`). */
  const signIn = useCallback(async () => {
    setSigningIn(true);
    setError(null);
    try {
      return await invoke<KeyStatus>("openrouter_sign_in");
    } catch (err) {
      const message = String(err);
      if (message !== CANCELLED) setError(message);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const cancel = useCallback(() => {
    invoke("openrouter_cancel_sign_in").catch(() => {});
  }, []);

  return { signingIn, error, setError, signIn, cancel };
}

/** The saved key's page on OpenRouter, where its owner can limit or delete
 *  it; null without a key. */
export function openRouterKeyPage(): Promise<string | null> {
  return invoke<string | null>("openrouter_key_page").catch(() => null);
}
