// The settings sidebar's own two-tone solid icons, in src/assets/icons/nav. How
// they're drawn, and the script that builds them, is in ICONS.md.
import { forwardRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react";

export interface NavIconProps extends Omit<SVGProps<SVGSVGElement>, "ref" | "children"> {
  size?: number | string;
}

export type NavIcon = ForwardRefExoticComponent<NavIconProps & RefAttributes<SVGSVGElement>>;

const files = import.meta.glob<string>("../assets/icons/nav/*.svg", { query: "?raw", import: "default", eager: true });

function icon(name: string): NavIcon {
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

export const HouseNavIcon = icon("house");
export const GearNavIcon = icon("gear");
export const HardDriveNavIcon = icon("hard-drive");
export const MagnifierNavIcon = icon("magnifier");
export const GlobeNavIcon = icon("globe");
export const TerminalNavIcon = icon("terminal");
export const KeyNavIcon = icon("key");
export const WrenchNavIcon = icon("wrench");
export const InfoNavIcon = icon("info");
