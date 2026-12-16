// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowOutNavIcon } from "@/lib/nav-icons";
import type { KeyStatus } from "@/lib/web-search";
import { openRouterKeyPage, useOpenRouterSignIn } from "@/lib/openrouter";
import { ActionButton } from "@/settings/controls";
import { keepOpenFor, keepOpenWhile } from "@/settings/keep-open";
import openRouterLogo from "@/assets/logos/openrouter.svg";

// "Sign in with OpenRouter": one click instead of making and pasting a key.
// The key it makes is the same OpenRouter key the table below shows.

function openInBrowser(url: string) {
  keepOpenFor();
  invoke("open_url", { url, browser: null }).catch(() => {});
}

export function OpenRouterCard({
  hint,
  onSignedIn,
  onRemove,
}: {
  /** The saved key's last four characters; null without one, undefined while loading. */
  hint: string | null | undefined;
  onSignedIn: (status: KeyStatus) => void;
  /** Resolves with a message to show if the key wasn't removed. */
  onRemove: () => Promise<string | null>;
}) {
  const { signingIn, error, setError, signIn, cancel } = useOpenRouterSignIn();
  // After removing a key, its page on OpenRouter, to delete it there too.
  const [removedPage, setRemovedPage] = useState<string | null>(null);

  const start = async () => {
    setRemovedPage(null);
    // The browser takes the focus, which would close this window.
    const status = await keepOpenWhile(signIn());
    if (status) onSignedIn(status);
  };

  const manage = async () => {
    const page = await openRouterKeyPage();
    if (page) openInBrowser(page);
  };

  const remove = async () => {
    const page = await openRouterKeyPage();
    const failed = await onRemove();
    if (failed) setError(failed);
    else setRemovedPage(page);
  };

  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-[#0c0c0c] ring-1 ring-white/[0.07]">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-zinc-800">
          <img src={openRouterLogo} alt="" className="size-[18px] invert" draggable={false} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-[12px] leading-4 text-white">Use your OpenRouter account</h2>
          <p className="text-[11px] leading-4 text-zinc-500">
            {hint
              ? "Questions sent to OpenRouter use this key and your OpenRouter credits. Free models don't need any."
              : "Sign in instead of pasting a key. OpenRouter makes a key for Better Search, and you can set its credit limit first. Free models don't need credits."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] px-3.5 py-2.5">
        {hint === undefined ? (
          <div className="h-7 w-44 animate-pulse rounded-md bg-white/[0.06]" />
        ) : signingIn ? (
          <>
            <span className="min-w-0 flex-1 text-[11px] leading-4 text-zinc-300" role="status">
              Finish signing in in your browser…
            </span>
            <ActionButton onClick={cancel}>Cancel</ActionButton>
          </>
        ) : hint ? (
          <>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate text-[12px] leading-4 text-white">OpenRouter connected</span>
              <span className="truncate font-mono text-[11px] leading-4 text-zinc-500" aria-label={`Key ending in ${hint}`}>
                ••••{hint}
              </span>
            </span>
            <ActionButton onClick={manage}>
              Manage key
              <ArrowOutNavIcon size={11} />
            </ActionButton>
            <ActionButton onClick={remove}>Remove</ActionButton>
          </>
        ) : (
          <button
            type="button"
            onClick={start}
            className="inline-flex h-7 shrink-0 items-center gap-2 rounded-md bg-white px-3 text-[12px] leading-4 font-medium text-black outline-hidden transition-colors duration-150 hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-[#6B97FF]"
          >
            <img src={openRouterLogo} alt="" className="size-3.5" draggable={false} />
            Sign in with OpenRouter
          </button>
        )}
      </div>

      {removedPage && !hint && (
        <p className="border-t border-white/[0.06] px-3.5 py-2 text-[11px] leading-4 text-zinc-500">
          Removed from this PC. The key still works on OpenRouter until you delete it there.{" "}
          <button type="button" onClick={() => openInBrowser(removedPage)} className="text-zinc-300 underline hover:text-white">
            Delete it on OpenRouter
          </button>
        </p>
      )}

      {error && (
        <p role="alert" className="border-t border-white/[0.06] px-3.5 py-2 text-[11px] leading-4 text-red-400">
          {error}
        </p>
      )}
    </section>
  );
}
