import React from "react";
import { MAP } from "../constants";

// Named for the layout, not the width: desktop keeps the two floating cards, tablet merges them into one
// side panel, mobile into a drag-up bottom sheet. Where the width itself matters, the CSS says so instead
// (FloatingSearch's `lg:` classes).
export type LayoutMode = "mobile" | "tablet" | "desktop";

// Must agree with --breakpoint-md / --breakpoint-lg in app/globals.css, which the `md:` and `lg:` variants
// compile against; disagree by a pixel and the JS picks one layout while the CSS paints another.
const BREAKPOINT = { md: 840, lg: 1200 } as const;

const MOBILE = `(max-width: ${BREAKPOINT.md - 1}px)`;
const TABLET = `(min-width: ${BREAKPOINT.md}px) and (max-width: ${BREAKPOINT.lg - 1}px)`;

// A height edge: whether an information panel can stack its Stops and Services sections or must tab them, as
// mobile always does. Each stacked pane keeps MAX_LIST_ROWS rows (listFloor(), see useResizableSecondary),
// and what fits depends on the header: a route variant's (148px) needs ~450px of viewport, a vehicle's
// (260px: image, chips, disruption banner) ~530px. 600 clears the heavier case. Material 3's height edge,
// 480, still leaves a vehicle cramped. Not a Tailwind variant: the sections are stacked or tabbed by a prop.
const STACK_MIN_HEIGHT = 600;
const TALL = `(min-height: ${STACK_MIN_HEIGHT}px)`;

// The JS twin of the `compact:` variant in app/globals.css; keep the two in step. True when controls are
// mouse-sized: rows 24px instead of 32, icon buttons 16px instead of 24, text a step down. Width and pointer
// both, because a touch tablet is wide enough for the side panel and still needs finger-sized targets.
const COMPACT = `(min-width: ${BREAKPOINT.md}px) and (pointer: fine)`;

// One MediaQueryList per query for the whole app, not per subscriber: the subscribers are the map markers
// and list rows, several hundred of them. Created on first read (never during SSR) and never torn down.
type Watched = {
  listeners: Set<() => void>;
  matches: boolean;
  query: MediaQueryList;
};
const watched = new Map<string, Watched>();

function watch(media: string): Watched | null {
  if (typeof window === "undefined") return null;
  const existing = watched.get(media);
  if (existing) return existing;
  const query = window.matchMedia(media);
  const entry: Watched = {
    query,
    matches: query.matches,
    listeners: new Set(),
  };
  query.addEventListener("change", (event) => {
    entry.matches = event.matches;
    for (const listener of entry.listeners) listener();
  });
  watched.set(media, entry);
  return entry;
}

// `fallback` is what SSR sees, and differs per query; see each caller below.
const mediaMatches = (media: string, fallback: boolean) =>
  watch(media)?.matches ?? fallback;

function useMedia(media: string, fallback: boolean): boolean {
  return React.useSyncExternalStore(
    (notify) => {
      const entry = watch(media);
      entry?.listeners.add(notify);
      return () => {
        entry?.listeners.delete(notify);
      };
    },
    () => mediaMatches(media, fallback),
    () => fallback,
  );
}

/** Whether controls are mouse-sized: the density switch, for everything CSS can't size. Read at call time
 *  so the pane floors in useResizableSecondary measure in whichever row height is rendering.
 *
 *  Deliberately one question, not a separate pointer-only `isTouch()`: a narrow window with a mouse rendered
 *  finger-sized rows next to mouse-sized markers. !COMPACT is exactly "narrow or coarse". */
export const isCompact = () => mediaMatches(COMPACT, true);

/** For what must be rebuilt on a change: a route badge, whose box and font are computed in JS (see
 *  calculateFontSize; rows reach it through useRowIconSize), and the map markers, imperative DOM built in an
 *  effect. */
export const useCompact = () => useMedia(COMPACT, true);

/** The target of a point focus and the cap on a bounds fit, for the pointer in use (see MAP.zoom.focus).
 *  Read at call time, so a focus after a resize past the breakpoint or a mouse plugged in matches the
 *  screen. */
export const focusZoom = () =>
  MAP.zoom.focus[isCompact() ? "compact" : "roomy"];

// Kept between the focused feature and every viewport edge. Each edge's fit padding is this gap plus
// whatever panel occupies that edge.
const GAP = 32;

// Px. The JS twin of --panel-gap / --panel-width in app/globals.css: the CSS places the panels, this tells
// the map how much room they take. Can't share a value (getComputedStyle hands back the calc() expression,
// not px), so keep them in step by hand; *4 is Tailwind's 0.25rem spacing unit. Exported for BottomSheet's
// `aside`, which offsets by the same gap.
export const PANEL_GAP = 3 * 4; // --panel-gap  (inset-3)
// --panel-width: w-90 (360px) for a finger, w-80 (320px) for a mouse.
const panelWidth = () => (isCompact() ? 80 : 90) * 4;

// Before the gap: its own edge inset plus its width.
const sidePanel = () => PANEL_GAP + panelWidth();

// The floating search bar's measured height (desktop and tablet). It sits at the top of the clear band where
// a fit centres things, so a focused feature could land under it. null when unmounted (mobile) or focused:
// an open results dropdown can be nearly viewport-tall, and selecting a result closes it anyway.
let searchHeight: number | null = null;
export function setSearchHeight(h: number | null) {
  searchHeight = h;
}

// The mobile sheet's "half" (mid) snap height, which a selection auto-expands the sheet to. getFitPadding
// pads by it rather than a viewport fraction, which over-pads tall phones (the mid snap is only ~5 rows).
// null until the sheet measures.
let sheetHalfHeight: number | null = null;
const sheetHalfHeightListeners = new Set<() => void>();
export function setSheetHalfHeight(h: number | null) {
  // measure() re-publishes on every background re-render (vehicle polls), and a no-op notify would re-fire
  // the focus re-centre.
  if (h === sheetHalfHeight) return;
  sheetHalfHeight = h;
  for (const fn of sheetHalfHeightListeners) fn();
}

// A focus effect depends on this so it re-centres when the details header settles and republishes a
// different mid height (the fit fires on the first commit, a hair before the header's async lines).
export function useSheetHalfHeight(): number | null {
  return React.useSyncExternalStore(
    (fn) => {
      sheetHalfHeightListeners.add(fn);
      return () => sheetHalfHeightListeners.delete(fn);
    },
    () => sheetHalfHeight,
    () => null,
  );
}

// The sheet's settled snap height (peek / half / full), published on settle, not mid-drag, so a fit centres
// the feature in the map visible at the current snap. getFitPadding caps it (see there). null until mounted.
let sheetHeight: number | null = null;
const sheetHeightListeners = new Set<() => void>();
export function setSheetHeight(h: number | null) {
  if (h === sheetHeight) return;
  sheetHeight = h;
  for (const fn of sheetHeightListeners) fn();
}
// useVehicleFollow depends on it, so the followed vehicle re-centres when the user drags the sheet.
export function useSheetHeight(): number | null {
  return React.useSyncExternalStore(
    (fn) => {
      sheetHeightListeners.add(fn);
      return () => sheetHeightListeners.delete(fn);
    },
    () => sheetHeight,
    () => null,
  );
}

// Padding for fitBounds/fitScreen so the focused feature clears the current layout's panels: desktop clears
// left and right, tablet the left side panel, mobile the bottom sheet. Read at call time rather than via the
// hook, so it reflects the live viewport without threading the mode through every fit.
export function getFitPadding() {
  // Its edge inset plus its height, like sidePanel(). Zero until measured, and on mobile.
  const searchExtent = searchHeight != null ? PANEL_GAP + searchHeight : 0;
  // Also the SSR fallback.
  const desktop = {
    top: searchExtent + GAP,
    bottom: GAP,
    left: sidePanel() + GAP,
    right: sidePanel() + GAP,
  };
  if (typeof window === "undefined") return desktop;
  if (window.matchMedia(MOBILE).matches) {
    // Reserve the sheet's current snap height, so the feature centres in the map visible above it. A rough
    // fraction until the sheet has measured.
    const half = sheetHalfHeight ?? Math.round(window.innerHeight * 0.45);
    // Capped at the mid height so the full snap doesn't reserve the whole screen, then again so the padding
    // leaves a band to fit into: the mid height can itself clamp to the max (on a 440px phone with a vehicle
    // selected both were ~406px, so this asked for 470px of padding inside a 440px viewport and the map
    // panned for nothing).
    const usable = window.innerHeight - 3 * GAP;
    const reserve = Math.max(0, Math.min(sheetHeight ?? half, half, usable));
    return { top: GAP, bottom: reserve + GAP, left: GAP, right: GAP };
  }
  if (window.matchMedia(TABLET).matches)
    return {
      top: searchExtent + GAP,
      bottom: GAP,
      left: sidePanel() + GAP,
      right: GAP,
    };
  return desktop;
}

// Two edge gaps plus room for a marker. Below this, moving the camera only hides the feature elsewhere.
const MIN_MAP_BAND = 3 * GAP;

/** Whether any map remains to fit into at the sheet's current snap. False only when the mobile sheet has all
 *  but covered the viewport, which landscape phones reach easily: at 667x375 a selection leaves a 30px
 *  strip, and getFitOffset would shift the camera ~139px into a band the sheet sits on.
 *
 *  Consulted by camera moves that respond to the sheet's height; a fit the user asked for (a search result,
 *  a station badge) still runs, since they will drag the sheet down to look. */
export function hasMapRoom(): boolean {
  if (typeof window === "undefined") return true;
  if (!window.matchMedia(MOBILE).matches) return true;
  const covered = sheetHeight ?? sheetHalfHeight ?? 0;
  return window.innerHeight - covered >= MIN_MAP_BAND;
}

// Offset for flyTo/easeTo so a centred feature lands in the same clear region fitBounds targets rather than
// the container centre under a panel: (left−right)/2, (top−bottom)/2 of the fit padding.
export function getFitOffset(): [number, number] {
  const { top, bottom, left, right } = getFitPadding();
  return [(left - right) / 2, (top - bottom) / 2];
}

/** Whether there's vertical room to stack an information panel's sections instead of tabbing them. Mobile
 *  always tabs: the sheet's snap heights are measured against the tabbed layout (halfExtra is built from
 *  PANE_FLOOR_MOBILE). See ResponsiveLayout. */
export function useTallEnough(): boolean {
  // Matches SSR on the first render, corrected on mount. True by default, as useLayoutMode assumes
  // "desktop".
  const [tall, setTall] = React.useState(true);
  React.useEffect(() => {
    const query = window.matchMedia(TALL);
    const update = () => setTall(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return tall;
}

export function useLayoutMode(): LayoutMode {
  // Matches SSR on the first render, corrected on mount.
  const [mode, setMode] = React.useState<LayoutMode>("desktop");
  React.useEffect(() => {
    const mobile = window.matchMedia(MOBILE);
    const tablet = window.matchMedia(TABLET);
    const update = () =>
      setMode(
        mobile.matches ? "mobile" : tablet.matches ? "tablet" : "desktop",
      );
    update();
    mobile.addEventListener("change", update);
    tablet.addEventListener("change", update);
    return () => {
      mobile.removeEventListener("change", update);
      tablet.removeEventListener("change", update);
    };
  }, []);
  return mode;
}
