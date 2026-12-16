// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useState, type ComponentType } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { ArrowOutNavIcon, LockNavIcon, RefreshNavIcon, StopwatchNavIcon } from "@/lib/nav-icons";
import { ActionButton, Group, Row } from "@/settings/controls";
import { Logo, Wordmark } from "@/lib/brand";
import githubSvg from "@/assets/logos/github.svg?raw";
import xSvg from "@/assets/logos/x.svg?raw";

const REPO = "https://github.com/atharv-rem/better-search";
const LICENSE_URL = `${REPO}/blob/main/LICENSE`;
const NOTICE_URL = `${REPO}/blob/main/NOTICE`;

/** Your X (Twitter) profile, linked from the author row. */
const X_HANDLE = "@atharv_rem";
const X_URL = "https://x.com/atharv_rem";

function openUrl(url: string) {
  invoke("open_url", { url }).catch(() => {});
}

/** A company's logo, inline so it takes the button's text colour. */
function BrandLogo({ svg, className }: { svg: string; className?: string }) {
  const inner = svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>")).replace(/<title>[^<]*<\/title>/, "");
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true" className={className} dangerouslySetInnerHTML={{ __html: inner }} />
  );
}

const legalLink =
  "rounded-sm underline decoration-white/20 underline-offset-[3px] transition-colors hover:text-white hover:decoration-white/60 outline-none focus-visible:ring-2 focus-visible:ring-white/50";

/** A link in the footer, as a small pill that opens in the browser. */
function FooterLink({ url, label }: { url: string; label: string }) {
  return (
    <button
      type="button"
      onClick={() => openUrl(url)}
      className="group flex h-6 items-center gap-1 rounded-full bg-white/[0.04] pr-2 pl-2.5 text-[11px] leading-none text-zinc-300 ring-1 ring-white/[0.07] transition-colors outline-none hover:bg-white/[0.08] hover:text-white focus-visible:ring-2 focus-visible:ring-white/50"
    >
      {label}
      <ArrowOutNavIcon size={11} className="text-zinc-500 transition-colors group-hover:text-zinc-200" />
    </button>
  );
}

const POINTS: { icon: ComponentType<{ size?: number }>; title: string; text: string }[] = [
  { icon: StopwatchNavIcon, title: "Instant", text: "Results appear while you type, from every drive." },
  { icon: RefreshNavIcon, title: "Always current", text: "Reads the file list once, then follows every change." },
  { icon: LockNavIcon, title: "Private", text: "Runs on your computer. Nothing leaves it." },
];

/** About: why Better Search exists and who makes it. Updates have their own page. */
export function AboutSection() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  return (
    <>
      {/* The app icon, name and version. */}
      <div className="rounded-xl bg-[#0c0c0c] px-4 py-4 ring-1 ring-white/[0.07]">
        <div className="flex items-center gap-3.5">
          <div className="flex size-11 shrink-0 items-center justify-center rounded-[10px] bg-[#dc2626]">
            <Logo className="size-6 text-white" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Wordmark className="block h-4 w-auto self-start text-white" />
            <span className="text-[11px] leading-4 text-zinc-500">Fast file search for Windows</span>
          </div>
          {version && (
            <span className="shrink-0 rounded-full bg-white/[0.07] px-2 py-1 text-[10px] leading-none font-medium text-zinc-300">
              v {version}
            </span>
          )}
        </div>
      </div>

      <Group>
        <p className="px-4 py-3.5 text-[12px] leading-[19px] text-zinc-300">
          Finding a file on Windows shouldn't mean waiting. The built-in search scans as you type, mixes in web results
          you didn't ask for, and often misses the file you know is there. Better Search is the opposite: press the
          shortcut, type part of a name, press Enter.
        </p>
        <div className="grid grid-cols-3 divide-x divide-white/[0.06]">
          {POINTS.map(({ icon: Icon, title, text }) => (
            <div key={title} className="flex flex-col gap-1.5 px-4 py-3.5">
              <span className="flex size-6 items-center justify-center rounded-md bg-white/[0.06] text-zinc-300">
                <Icon size={14} />
              </span>
              <span className="text-[12px] leading-4 font-medium text-white">{title}</span>
              <span className="text-[11px] leading-4 text-zinc-500">{text}</span>
            </div>
          ))}
        </div>
      </Group>

      <Group>
        <Row
          icon={
            <span className="flex size-8 items-center justify-center rounded-full bg-white/[0.08] text-[11px] font-semibold text-zinc-200">
              AR
            </span>
          }
          label="Atharv Remeshan"
          description="Designs, builds and maintains Better Search."
        >
          <div className="flex gap-1.5">
            <ActionButton onClick={() => openUrl(X_URL)} aria-label={`${X_HANDLE} on X`}>
              <BrandLogo svg={xSvg} className="size-3" />
              {X_HANDLE}
            </ActionButton>
            <ActionButton onClick={() => openUrl(REPO)}>
              <BrandLogo svg={githubSvg} className="size-3.5" />
              GitHub
            </ActionButton>
          </div>
        </Row>
      </Group>

      {/* GPL-3.0's Appropriate Legal Notices (copyright, no warranty, the right to
          share it, where to read the license) and the credit NOTICE requires every
          version to keep. */}
      <footer className="flex w-full flex-col overflow-hidden rounded-xl bg-linear-to-b from-[#101010] to-[#0a0a0a] shadow-[inset_0_1px_0_rgb(255_255_255/0.05)] ring-1 ring-white/[0.07]">
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-[12px] leading-4 font-medium whitespace-nowrap text-zinc-100">Originally created by Atharv Remeshan</span>
            <span className="text-[11px] leading-4 text-zinc-500">© 2026 Atharv Remeshan</span>
          </div>
          <div className="flex shrink-0 items-center">
            <FooterLink url={REPO} label="github.com/atharv-rem/better-search" />
          </div>
        </div>
        <div className="h-px bg-linear-to-r from-transparent via-white/[0.08] to-transparent" />
        <div className="flex items-center justify-between gap-4 px-4 py-2.5 text-[11px] leading-4">
          <span className="text-zinc-500">Free software: you can share and change it under GPL-3.0. No warranty.</span>
          <span className="flex shrink-0 items-center gap-2 text-zinc-400">
            <button type="button" onClick={() => openUrl(LICENSE_URL)} className={legalLink}>
              License
            </button>
            <span aria-hidden="true" className="size-0.5 rounded-full bg-zinc-600" />
            <button type="button" onClick={() => openUrl(NOTICE_URL)} className={legalLink}>
              Notice
            </button>
          </span>
        </div>
      </footer>
    </>
  );
}
