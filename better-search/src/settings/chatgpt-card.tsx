// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArrowOutNavIcon } from "@/lib/nav-icons";
import { CHATGPT_USAGE_URL, type ChatGptStatus, type useChatGpt } from "@/lib/chatgpt";
import { ActionButton } from "@/settings/controls";
import { keepOpenFor, keepOpenWhile } from "@/settings/keep-open";
import { cn } from "@/lib/utils";
// OpenAI's approved Sign in with ChatGPT logos, bundled as published.
import chatGptLogoBlack from "@/assets/logos/chatgpt-black.svg";
import chatGptLogoWhite from "@/assets/logos/chatgpt-white.svg";

// "Use your ChatGPT plan": Sign in with ChatGPT, laid out as OpenAI's UI/UX
// guidelines ask (developers.openai.com/siwc/ui-ux-guidelines): the "Continue
// with ChatGPT" button, plan use kept apart from API keys, a "Manage usage"
// link to ChatGPT's usage settings, and a welcome shown only once.

const PRIVACY_URL = "https://github.com/atharv-rem/better-search/blob/main/PRIVACY.md";

function openInBrowser(url: string) {
  keepOpenFor();
  invoke("open_url", { url, browser: null }).catch(() => {});
}

/** The sign-in card, above the AI settings. `onPlanReady` runs after a
 *  sign-in that may use the plan, to answer with it. (Signing out turns
 *  ChatGPT answers off in the shell.) */
export function ChatGptCard({ chatGpt, onPlanReady }: { chatGpt: ReturnType<typeof useChatGpt>; onPlanReady: () => void }) {
  const { status, signingIn, error } = chatGpt;
  const [unconfirmed, setUnconfirmed] = useState(false);
  const account = status?.account ?? null;

  const signIn = async (saved: string | null, reconsent = false) => {
    setUnconfirmed(false);
    // The browser takes the focus, which would close this window.
    const next = await keepOpenWhile(chatGpt.signIn(saved, reconsent));
    if (next?.account?.plan) onPlanReady();
  };

  const signOut = async () => {
    const revoked = await chatGpt.signOut();
    setUnconfirmed(!revoked);
  };

  return (
    <section className="flex flex-col overflow-hidden rounded-xl bg-[#0c0c0c] ring-1 ring-white/[0.07]">
      <div className="flex items-start gap-3 px-3.5 py-3">
        <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-black ring-1 ring-white/[0.1]">
          <img src={chatGptLogoWhite} alt="" className="size-[18px]" draggable={false} />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="text-[12px] leading-4 text-white">Use your ChatGPT plan</h2>
          <p className="text-[11px] leading-4 text-zinc-500">
            {account
              ? account.plan
                ? "Questions use the usage included in your ChatGPT plan, instead of an API key."
                : "Better Search isn't allowed to use your ChatGPT plan, so questions can't use it. Allow it, or add an API key below."
              : "Answer questions with the usage included in your ChatGPT Plus or Pro plan, instead of an API key. Better Search doesn't charge for this."}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-white/[0.06] px-3.5 py-2.5">
        {status === null ? (
          <div className="h-7 w-44 animate-pulse rounded-md bg-white/[0.06]" />
        ) : signingIn ? (
          <>
            <span className="min-w-0 flex-1 text-[11px] leading-4 text-zinc-300" role="status">
              Finish signing in in your browser…
            </span>
            <ActionButton onClick={chatGpt.cancel}>Cancel</ActionButton>
          </>
        ) : account ? (
          <SignedIn status={status} onAllowPlan={() => signIn(null, true)} onSignOut={signOut} />
        ) : (
          <SignedOut status={status} onSignIn={signIn} />
        )}
      </div>

      {/* OpenAI's Sign in with ChatGPT Terms (2.3) ask for the privacy notice
          before any of the user's data is processed, so it sits under the button. */}
      {status !== null && !signingIn && !account && (
        <p className="border-t border-white/[0.06] px-3.5 py-2 text-[11px] leading-4 text-zinc-500">
          OpenAI shares your name and email with Better Search, which keeps them on this PC.{" "}
          <button type="button" onClick={() => openInBrowser(PRIVACY_URL)} className="text-zinc-300 underline hover:text-white">
            Privacy
          </button>
        </p>
      )}

      {(error || unconfirmed) && (
        <p role="alert" className="border-t border-white/[0.06] px-3.5 py-2 text-[11px] leading-4 text-red-400">
          {error ??
            "Signed out on this PC, but OpenAI couldn't be reached to end the sign-in. You can disconnect Better Search in your ChatGPT settings."}
        </p>
      )}

      {account?.plan && !status?.welcomed && <Welcome onDone={chatGpt.markWelcomed} />}
    </section>
  );
}

/** Sign in with ChatGPT's button, in OpenAI's white format. */
function ContinueButton({ onClick, label = "Continue with ChatGPT" }: { onClick: () => void; label?: string }) {
  return (
    <button
      type="button"
      data-oai-siwc-button=""
      onClick={onClick}
      className="inline-flex h-7 shrink-0 items-center gap-2 rounded-md bg-white px-3 text-[12px] leading-4 font-medium text-black outline-hidden transition-colors duration-150 hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-[#6B97FF]"
    >
      <img src={chatGptLogoBlack} alt="" className="size-3.5" draggable={false} />
      {label}
    </button>
  );
}

function SignedOut({ status, onSignIn }: { status: ChatGptStatus; onSignIn: (saved: string | null) => void }) {
  const last = status.saved[0] ?? null;
  return (
    <>
      <ContinueButton onClick={() => onSignIn(last?.id ?? null)} />
      {last && (
        <>
          <span className="min-w-0 truncate text-[11px] leading-4 text-zinc-500">as {last.email}</span>
          <button
            type="button"
            onClick={() => onSignIn(null)}
            className="ms-auto shrink-0 text-[11px] leading-4 text-zinc-300 hover:text-white"
          >
            Use a different account
          </button>
        </>
      )}
    </>
  );
}

function SignedIn({
  status,
  onAllowPlan,
  onSignOut,
}: {
  status: ChatGptStatus;
  onAllowPlan: () => void;
  onSignOut: () => void;
}) {
  const account = status.account!;
  const who = account.name || account.email;
  return (
    <>
      <span
        aria-hidden="true"
        className="grid size-6 shrink-0 place-items-center rounded-full bg-zinc-700 text-[11px] font-medium text-white uppercase"
      >
        {who.slice(0, 1)}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[12px] leading-4 text-white">{who}</span>
        <span className={cn("truncate text-[11px] leading-4", account.plan ? "text-emerald-400" : "text-zinc-500")}>
          {account.plan ? "Using ChatGPT plan" : account.email}
        </span>
      </span>
      {account.plan ? (
        <ActionButton onClick={() => openInBrowser(CHATGPT_USAGE_URL)}>
          Manage usage
          <ArrowOutNavIcon size={11} />
        </ActionButton>
      ) : (
        <ContinueButton onClick={onAllowPlan} label="Use my ChatGPT plan" />
      )}
      <ActionButton onClick={onSignOut}>Sign out</ActionButton>
    </>
  );
}

/** Shown once, the first time the plan is in use. */
function Welcome({ onDone }: { onDone: () => void }) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="chatgpt-welcome-title"
      className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-6 motion-safe:animate-fade-in"
      onKeyDown={(e) => e.key === "Escape" && onDone()}
    >
      <div className="flex w-full max-w-[320px] flex-col items-center gap-3 rounded-2xl bg-[#111] p-5 text-center ring-1 ring-white/[0.1]">
        <span className="grid size-10 place-items-center rounded-xl bg-black ring-1 ring-white/[0.12]">
          <img src={chatGptLogoWhite} alt="" className="size-6" draggable={false} />
        </span>
        <h2 id="chatgpt-welcome-title" className="text-[14px] leading-5 font-medium text-white">
          You're using your ChatGPT plan
        </h2>
        <p className="text-[12px] leading-[18px] text-zinc-400">
          Eligible usage in Better Search uses your ChatGPT plan. Manage usage in your{" "}
          <button type="button" onClick={() => openInBrowser(CHATGPT_USAGE_URL)} className="text-zinc-200 underline hover:text-white">
            ChatGPT settings
          </button>
          .
        </p>
        <ActionButton autoFocus variant="primary" className="mt-1 w-full justify-center" onClick={onDone}>
          Got it
        </ActionButton>
      </div>
    </div>
  );
}
