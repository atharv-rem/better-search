// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

import { Fragment, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ArrowOutNavIcon,
  AskNavIcon,
  CalculatorNavIcon,
  FileSearchNavIcon,
  GlobeNavIcon,
  LinkNavIcon,
  MagnifierNavIcon,
  SnapNavIcon,
  TerminalNavIcon,
} from "@/lib/nav-icons";
import type { Settings } from "@/lib/settings";
import { ActionButton, Group, Keys, keysOf, Row } from "@/settings/controls";

type Save = (change: (s: Settings) => Settings) => Promise<string | null>;

/** The snap shortcut is fixed (SNAP_SHORTCUT in settings.rs). */
const SNAP_SHORTCUT = "Alt+W";

/** A keyboard shortcut and what it does, for the lists below. */
type Binding = { keys: readonly (readonly string[])[]; action: string };

const SNAP_KEYS: Binding[] = [
  { keys: [["←"], ["→"]], action: "Pick a layout, or a spot in it" },
  { keys: [["↑"], ["↓"]], action: "Move through the windows" },
  { keys: [["Enter"]], action: "Put the window in the spot" },
  { keys: [["Ctrl", "Enter"]], action: "Snap what's placed so far" },
  { keys: [["Esc"]], action: "Back to the layouts" },
];

// `save` too, as every section is given it; nothing here is saved any more.
export function ShortcutsSection({ settings }: { settings: Settings; save: Save }) {
  const reveals = settings.search.enter_reveals;
  const searchKeys: Binding[] = [
    { keys: [["↑"], ["↓"]], action: "Move through the results" },
    { keys: [["Enter"]], action: reveals ? "Show the result in Explorer" : "Open the result" },
    { keys: [["Ctrl", "Enter"]], action: reveals ? "Open the result" : "Show the result in Explorer" },
    { keys: [["Tab"], ["Shift", "Tab"]], action: "Switch between Files, Web, Inside files, Ask AI and Clipboard" },
    { keys: [["Tab", "Q"], ["Tab", "Shift", "Q"]], action: "Switch the file type: hold Tab and press Q" },
    { keys: [["Ctrl", "Tab"]], action: "Switch the browser in a web search" },
    { keys: [["Backspace"]], action: "Back to Files, from an empty search" },
    { keys: [["Esc"]], action: "Close the search" },
  ];

  return (
    <>
      <Group>
        <Row label="Search files" description="Opens and closes the search." icon={<MagnifierNavIcon size={18} />}>
          <Keys keys={keysOf(settings.shortcut)} />
        </Row>
        <Row label="Snap windows" description="Arranges your open windows into a layout." icon={<SnapNavIcon size={18} />}>
          <Keys keys={keysOf(SNAP_SHORTCUT)} />
        </Row>
      </Group>

      <Group>
        <Row
          label="Web"
          description={
            <>
              Choose Web under the search box, type <Example>cats</Example> and press <Keys keys={["Enter"]} /> to search the web.
            </>
          }
          icon={<GlobeNavIcon size={18} />}
        />
        <Row
          label="Inside files"
          description={
            <>
              Choose Inside files and type <Example>tax notes</Example> to find files with those words inside, using Windows
              Search's index.
            </>
          }
          icon={<FileSearchNavIcon size={18} />}
        >
          <ActionButton
            aria-label="Open Windows indexing options"
            title="Choose the folders Windows Search reads"
            onClick={() => invoke("open_indexing_options").catch((err) => console.error("Failed to open indexing options:", err))}
          >
            <ArrowOutNavIcon size={14} />
            Indexed folders
          </ActionButton>
        </Row>
        <Row
          label="Ask AI"
          description={
            <>
              Choose Ask AI, type <Example>why is the sky blue</Example> and press <Keys keys={["Enter"]} /> to ask the AI chosen
              in API keys.
            </>
          }
          icon={<AskNavIcon size={18} />}
        />
        <Row
          label="Calculator"
          description={
            <>
              Start or end with = to work something out, like <Example>=12*4</Example>. <Keys keys={["Enter"]} /> copies the
              answer.
            </>
          }
          icon={<CalculatorNavIcon size={18} />}
        />
        <Row
          label="Websites"
          description={
            <>
              Type an address, like <Example>github.com</Example>, to open it in your browser.
            </>
          }
          icon={<LinkNavIcon size={18} />}
        />
        <Row
          label="Terminal"
          description={
            <>
              Open a new terminal and type <Example>bs invoice</Example> to find files by name. <Example>bs --help</Example> lists
              the rest.
            </>
          }
          icon={<TerminalNavIcon size={18} />}
        />
      </Group>

      <Group>
        <BindingList bindings={searchKeys} />
      </Group>

      <Group>
        <BindingList bindings={SNAP_KEYS} />
      </Group>
    </>
  );
}

/** Something to type, in the search bar's look. */
function Example({ children }: { children: ReactNode }) {
  return (
    <span className="mx-0.5 inline-flex h-5 items-center rounded-md bg-black px-1.5 align-middle font-mono text-[11px] leading-3 text-zinc-100 ring-1 ring-white/10">
      {children}
    </span>
  );
}

function BindingList({ bindings }: { bindings: Binding[] }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] py-1">
      {bindings.map(({ keys, action }) => (
        <div key={action} className="col-span-2 grid grid-cols-subgrid items-center gap-x-4 px-3.5 py-1.5">
          <dt className="text-[12px] leading-4 text-zinc-300">{action}</dt>
          <dd className="flex items-center justify-end gap-1.5 text-[11px] leading-4 text-zinc-600">
            {keys.map((k, i) => (
              <Fragment key={i}>
                {i > 0 && <span>{k.length > 1 || keys[0].length > 1 ? "or" : "/"}</span>}
                <Keys keys={k} />
              </Fragment>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}
