import { useEffect, useState, type ComponentType } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { ArrowOutNavIcon, LockNavIcon, RefreshNavIcon, StopwatchNavIcon } from "@/lib/nav-icons";
import { ActionButton, Group, Row } from "@/settings/controls";
import { Logo, Wordmark } from "@/lib/brand";

const REPO = "https://github.com/atharv-rem/better-search";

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
          <ActionButton onClick={() => invoke("open_url", { url: REPO }).catch(() => {})}>
            <ArrowOutNavIcon size={14} />
            GitHub
          </ActionButton>
        </Row>
      </Group>
    </>
  );
}
