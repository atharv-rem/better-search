// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { ArcBands } from "@/components/arc-bands";
import { Logo, Wordmark } from "@/lib/brand";

/** The settings home: the product mark on the red arc bands. */
export function HomeSection() {
  const [version, setVersion] = useState<string | null>(null);
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  return (
    <div className="relative isolate flex h-full w-full items-center justify-center overflow-hidden bg-black select-none">
      <ArcBands />

      <div className="flex items-center gap-3">
        <Logo className="size-5 text-white" />
        <h2 className="leading-none">
          <Wordmark className="block h-5 w-auto text-white" />
        </h2>
        {version && (
          // Bottom on the wordmark's baseline, which is the row's bottom: the logo and wordmark are both 20 px.
          <span className="self-end rounded-full bg-white px-2 py-0.5 text-[10px] leading-none font-semibold text-black">
            v {version}
          </span>
        )}
      </div>
    </div>
  );
}
