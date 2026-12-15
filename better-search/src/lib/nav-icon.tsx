// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 Atharv Remeshan. Part of Better Search: see LICENSE, and NOTICE for the additional terms.

// Turns one of the app's own two-tone icons (src/assets/icons/nav, drawn as
// ICONS.md says) into a component. The icons themselves are loaded by
// window-icons.ts and nav-icons.tsx, split so the search window only holds
// the few it draws.
import { forwardRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react";

export interface NavIconProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "children"> {
  size?: number | string;
}

export type NavIcon = ForwardRefExoticComponent<NavIconProps & RefAttributes<SVGSVGElement>>;

/** The icon `name` from `files`, an eager `?raw` glob of icon files. */
export function navIcon(files: Record<string, string>, name: string): NavIcon {
  const svg = files[`../assets/icons/nav/${name}.svg`] ?? "";
  // The file's own <svg> attributes are set on the element below.
  const inner = svg.slice(svg.indexOf(">") + 1, svg.lastIndexOf("</svg>"));
  const component = forwardRef<SVGSVGElement, NavIconProps>(({ size = "1em", ...props }, ref) => (
    <svg
      ref={ref}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 14 14"
      width={size}
      height={size}
      fill="currentColor"
      fillRule="evenodd"
      aria-hidden="true"
      {...props}
      dangerouslySetInnerHTML={{ __html: inner }}
    />
  ));
  component.displayName = name;
  return component;
}
