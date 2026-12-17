// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { disable as disableAutostart, enable as enableAutostart, isEnabled as autostartEnabled } from "@tauri-apps/plugin-autostart";
import { EyeNavIcon, PowerNavIcon, ResetNavIcon, ResizeNavIcon, TrashNavIcon } from "@/lib/nav-icons";
import { MinusIcon, PlusIcon } from "@/lib/phosphor";
import { BAR_OPACITY_MIN, BAR_OPACITY_STEP, UI_SCALE_MAX, UI_SCALE_MIN, UI_SCALE_STEP, type Settings } from "@/lib/settings";
import { cn } from "@/lib/utils";
import { ActionButton, Group, Row, Switch } from "@/settings/controls";
import { keepOpenFor } from "@/settings/keep-open";

type Save = (change: (s: Settings) => Settings) => Promise<string | null>;

export function GeneralSection({ settings, save }: { settings: Settings; save: Save }) {
  return (
    <>
      <Group>
        <LaunchAtStartupRow />
      </Group>
      <Group>
        <UiScaleRow scale={settings.ui_scale} save={save} />
      </Group>
      <Group>
        <BarOpacityRow opacity={settings.bar_opacity} save={save} />
      </Group>
      <Group>
        <UninstallRow />
      </Group>
    </>
  );
}

/** Starts Windows' uninstaller for the app (`uninstall_app`), which asks
 *  before removing anything. */
function UninstallRow() {
  const [error, setError] = useState<string | null>(null);
  const uninstall = () => {
    setError(null);
    keepOpenFor();
    invoke("uninstall_app").catch((err) => setError(`Couldn't start the uninstaller: ${err}`));
  };
  return (
    <Row label="Uninstall Better Search" error={error}>
      <ActionButton variant="danger" onClick={uninstall}>
        <TrashNavIcon size={14} />
        Uninstall
      </ActionButton>
    </Row>
  );
}

/** Windows' own startup list (HKCU\...\Run), not settings.json. */
function LaunchAtStartupRow() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    autostartEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);

  const toggle = async (on: boolean) => {
    setEnabled(on);
    try {
      await (on ? enableAutostart() : disableAutostart());
      setError(null);
    } catch (err) {
      setEnabled(!on);
      setError(String(err));
    }
  };

  return (
    <Row
      label="Launch at startup"
      description="Start Better Search when you sign in to Windows."
      error={error}
      icon={<PowerNavIcon size={18} />}
    >
      <Switch checked={enabled ?? false} disabled={enabled === null} onChange={toggle} label="Launch at startup" />
    </Row>
  );
}

const stepButton =
  "flex size-7 shrink-0 items-center justify-center rounded-lg bg-linear-to-b from-white/[0.1] to-white/[0.04] text-white shadow-[inset_0_1px_0_rgb(255_255_255/0.07),0_2px_6px_-2px_rgb(0_0_0/0.7)] ring-1 ring-white/[0.08] transition-[background-color,box-shadow] hover:from-white/[0.14] hover:to-white/[0.06] active:shadow-none disabled:pointer-events-none disabled:opacity-40";

/** The search window's zoom, in steps; the window refits to it. */
function UiScaleRow({ scale, save }: { scale: number; save: Save }) {
  return (
    <StepMeterRow
      label="Interface size"
      description="Makes the search bar, results and preview bigger or smaller."
      icon={<ResizeNavIcon size={18} />}
      value={scale}
      min={UI_SCALE_MIN}
      max={UI_SCALE_MAX}
      step={UI_SCALE_STEP}
      less="Smaller"
      more="Bigger"
      onChange={(v) => save((s) => ({ ...s, ui_scale: v }))}
    />
  );
}

/** How much of the desktop shows through the search bar, pills and results. */
function BarOpacityRow({ opacity, save }: { opacity: number; save: Save }) {
  return (
    <StepMeterRow
      label="Search bar opacity"
      description="Lets the desktop show through the search bar, its pills and the results."
      icon={<EyeNavIcon size={18} />}
      value={opacity}
      min={BAR_OPACITY_MIN}
      max={1}
      step={BAR_OPACITY_STEP}
      less="More see-through"
      more="More solid"
      onChange={(v) => save((s) => ({ ...s, bar_opacity: v }))}
    />
  );
}

/** A percentage set in steps: one bar per step, taller as it grows, the
 *  steps up to the current one lit like a volume meter, with − and + either
 *  side and a reset to 100%. */
function StepMeterRow({
  label,
  description,
  icon,
  value,
  min,
  max,
  step,
  less,
  more,
  onChange,
}: {
  label: string;
  description: string;
  icon: React.ReactNode;
  value: number;
  min: number;
  max: number;
  step: number;
  less: string;
  more: string;
  onChange: (value: number) => Promise<string | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  const percent = Math.round(value * 100);
  const steps = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => Math.round((min + i * step) * 100));
  const apply = async (next: number) => {
    // Rounded to the step, so repeated presses don't drift (0.1 + 0.2...).
    const rounded = Math.round(next / step) * step;
    setError(await onChange(Math.min(max, Math.max(min, rounded))));
  };

  return (
    <div>
      <Row label={label} description={description} error={error} icon={icon}>
        {percent !== 100 && (
          <ActionButton aria-label="Reset to 100%" onClick={() => apply(1)}>
            <ResetNavIcon size={14} />
            Reset
          </ActionButton>
        )}
        <span
          aria-live="polite"
          className="min-w-11 rounded-md bg-white/[0.05] px-1.5 py-1 text-center text-[12px] leading-4 font-medium text-white tabular-nums ring-1 ring-white/[0.07]"
        >
          {percent}%
        </span>
      </Row>
      <div className="flex items-center gap-3 px-3.5 pt-1 pb-4">
        <button type="button" aria-label={less} disabled={percent <= min * 100} onClick={() => apply(value - step)} className={stepButton}>
          <MinusIcon size={14} />
        </button>
        <div role="radiogroup" aria-label={label} className="flex h-7 flex-1 items-end gap-1">
          {steps.map((p, i) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={p === percent}
              aria-label={`${p}%`}
              title={`${p}%`}
              onClick={() => apply(p / 100)}
              className="group flex h-full flex-1 items-end"
            >
              <span
                className={cn(
                  "w-full rounded-[3px] transition-[background-color,box-shadow] duration-200",
                  p === percent
                    ? "bg-white shadow-[0_0_14px_rgb(255_255_255/0.35)]"
                    : p < percent
                      ? "bg-linear-to-t from-white/20 to-white/45 group-hover:to-white/60"
                      : "bg-white/[0.06] group-hover:bg-white/15",
                  p === 100 && p !== percent && "ring-1 ring-white/25 ring-inset"
                )}
                style={{ height: `${30 + (70 * i) / Math.max(1, steps.length - 1)}%` }}
              />
            </button>
          ))}
        </div>
        <button type="button" aria-label={more} disabled={percent >= max * 100} onClick={() => apply(value + step)} className={stepButton}>
          <PlusIcon size={14} />
        </button>
      </div>
    </div>
  );
}
