import React from "react";
import { cn } from "../lib/cn";

// dvh rather than vh: on mobile `100vh` is the height the page would have with the browser's address bar
// hidden, so a cap derived from it lets a panel grow taller than the visible area. `100dvh` is the area
// actually on screen. Matches the app container in maps.tsx, which is h-dvh for the same reason.
//
// For a panel pinned to both insets (the tablet side panel) this is exactly its height, so the cap is a
// no-op there rather than a second opinion about it.
export const PANEL_MAX_HEIGHT = "max-h-[calc(100dvh-2*var(--panel-gap))]";

/** The floating-card surface: the glass look every panel in the app shares — the desktop filter and
 *  information cards, the tablet side panel, and the floating search.
 *
 *  Exported because the tablet side panel is built by BottomSheet rather than by <Panel>, and its surface
 *  was a hand-copied duplicate of this list. Two copies of "what a panel looks like" is one too many: a
 *  change to the blur or the radius silently applied to the desktop cards and not the tablet one.
 *
 *  Positioning is deliberately NOT here. It is the one thing that genuinely differs — the desktop cards
 *  take only the height their content needs, while the tablet panel is pinned top and bottom and fills
 *  the viewport — so it belongs to the caller, next to the layout decision that drives it.
 *
 *  The mobile sheet does NOT use this: it is a solid surface with no backdrop-blur, because a
 *  viewport-wide blurred sheet is costly on low-end devices and hurts contrast over a busy map. That is a
 *  deliberate difference, not an oversight — see BottomSheet. */
export const PANEL_SURFACE =
  "select-none rounded-xl bg-ptv-black-10/80 text-text shadow-2xl backdrop-blur";

export function Panel({
  children,
  className = "",
  flow = false,
  ...props
}: {
  children: React.ReactNode;
  className?: string;
  /** Lay out in normal flow instead of absolutely — for a panel whose position its parent owns. */
  flow?: boolean;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        flow ? "" : "absolute z-10",
        PANEL_MAX_HEIGHT,
        PANEL_SURFACE,
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
