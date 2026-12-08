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
export const UpdateNavIcon = icon("update");
export const PowerNavIcon = icon("power");
export const FileNavIcon = icon("file");
export const SnapNavIcon = icon("snap");
export const FileSearchNavIcon = icon("file-search");
export const AskNavIcon = icon("ask");
export const CalculatorNavIcon = icon("calculator");
export const LinkNavIcon = icon("link");
export const RefreshNavIcon = icon("refresh");
export const CheckNavIcon = icon("check");
export const StopwatchNavIcon = icon("stopwatch");
export const LockNavIcon = icon("lock");
export const ArrowOutNavIcon = icon("arrow-out");
export const ClipboardNavIcon = icon("clipboard");
export const ErrorNavIcon = icon("error");
export const WarnNavIcon = icon("warn");
export const EnterNavIcon = icon("enter");
export const FolderOpenNavIcon = icon("folder-open");
export const EyeNavIcon = icon("eye");
export const ClearNavIcon = icon("clear");
export const HistoryNavIcon = icon("history");
export const TrashNavIcon = icon("trash");
export const ResetNavIcon = icon("reset");
export const MinusNavIcon = icon("minus");
export const PlusNavIcon = icon("plus");
export const ResizeNavIcon = icon("resize");
export const RamNavIcon = icon("ram");
export const FolderNavIcon = icon("folder");
export const CrossNavIcon = icon("cross");

// The Indexing page's file kinds, in the same style, each shown in its own colour.
export const KIND_ICONS = {
  apps: icon("kind-apps"),
  documents: icon("kind-documents"),
  images: icon("kind-images"),
  videos: icon("kind-videos"),
  audio: icon("kind-audio"),
  code: icon("kind-code"),
  archives: icon("kind-archives"),
  system: icon("kind-system"),
  other: icon("kind-other"),
} as const;
