// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// The app's logo and wordmark, inlined so they draw with the page instead of
// arriving later as separate image requests.
import type { SVGProps } from "react";
import logoSvg from "@/assets/brand/logo.svg?raw";
import wordmarkSvg from "@/assets/brand/wordmark.svg?raw";

type Props = Omit<SVGProps<SVGSVGElement>, "children" | "dangerouslySetInnerHTML">;

function parts(svg: string) {
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  // The file's black fill becomes currentColor, so the colour comes from CSS.
  const inner = svg
    .slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"))
    .replace(/fill="#000"/g, 'fill="currentColor"');
  // Width follows height, as it did for an <img>: an inline SVG would stretch to fill its box.
  const [, , w, h] = (viewBox ?? "0 0 1 1").split(/\s+/).map(Number);
  return { viewBox, inner, aspectRatio: `${w} / ${h}` };
}

const LOGO = parts(logoSvg);
const WORDMARK = parts(wordmarkSvg);

/** The four-shape mark, in the current colour. */
export function Logo(props: Props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={LOGO.viewBox}
      fill="currentColor"
      aria-hidden="true"
      {...props}
      dangerouslySetInnerHTML={{ __html: LOGO.inner }}
    />
  );
}

/** "better search", in the current colour. Size it by height; width follows. */
export function Wordmark(props: Props) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox={WORDMARK.viewBox}
      fill="currentColor"
      role="img"
      aria-label="better search"
      preserveAspectRatio="xMinYMid meet"
      {...props}
      style={{ aspectRatio: WORDMARK.aspectRatio, ...props.style }}
      dangerouslySetInnerHTML={{ __html: WORDMARK.inner }}
    />
  );
}
