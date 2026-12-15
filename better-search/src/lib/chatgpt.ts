// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

// Sign in with ChatGPT, to answer with the user's ChatGPT plan instead of an
// API key (chatgpt.rs). The tokens stay in the shell: pages only see who is
// signed in and whether the plan may be used.

/** Where users review and limit what each app uses of their plan. */
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

export interface ChatGptStatus {
  /** The account in use; null when signed out. */
  account: { email: string; name: string; plan: boolean } | null;
  /** Accounts signed in before, to sign in to again (`id` is the issued client ID). */
  saved: { id: string; email: string }[];
  /** The first-time "You're using your ChatGPT plan" welcome was shown. */
  welcomed: boolean;
}

const CANCELLED = "Sign-in cancelled.";

export function useChatGpt() {
  const [status, setStatus] = useState<ChatGptStatus | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<ChatGptStatus>("chatgpt_status")
      .then(setStatus)
      .catch(() => setStatus({ account: null, saved: [], welcomed: false }));
  }, []);

  /** Signs in in the browser: to the saved account `account`, or a new one.
   *  `reconsent` asks the signed-in account again for its plan. Resolves with
   *  the new status, or null when it didn't happen (the reason is in `error`). */
  const signIn = useCallback(async (account: string | null, reconsent = false) => {
    setSigningIn(true);
    setError(null);
    try {
      const next = await invoke<ChatGptStatus>("chatgpt_sign_in", { account, reconsent });
      setStatus(next);
      return next;
    } catch (err) {
      const message = String(err);
      if (message !== CANCELLED) setError(message);
      return null;
    } finally {
      setSigningIn(false);
    }
  }, []);

  const cancel = useCallback(() => {
    invoke("chatgpt_cancel_sign_in").catch(() => {});
  }, []);

  /** Resolves with whether OpenAI confirmed the sign-in was revoked. */
  const signOut = useCallback(async () => {
    setError(null);
    try {
      const { status: next, revoked } = await invoke<{ status: ChatGptStatus; revoked: boolean }>("chatgpt_sign_out");
      setStatus(next);
      return revoked;
    } catch (err) {
      setError(String(err));
      return true;
    }
  }, []);

  const markWelcomed = useCallback(() => {
    setStatus((s) => s && { ...s, welcomed: true });
    invoke("chatgpt_welcomed").catch(() => {});
  }, []);

  return { status, signingIn, error, signIn, cancel, signOut, markWelcomed };
}
