import React from "react";
import { MAP } from "../constants";

// Which responsive layout the panels use. Named for the LAYOUT, not the width: desktop keeps the two
// floating cards; tablet merges them into one side panel; mobile merges them into a drag-up bottom sheet.
// The components branch on which of those to build, so the width that triggers it is incidental here —
// where the width itself is what matters, the CSS says so instead (FloatingSearch's `lg:` classes).
export type LayoutMode = "mobile" | "tablet" | "desktop";

// The two layout edges, and the only place they appear on the JS side. They must agree with
// --breakpoint-md / --breakpoint-lg in app/globals.css, which is what the `md:` and `lg:` variants
// compile against: disagree by a pixel and there is a one-pixel width where the JS picks one layout and
// the CSS paints another.
//
// Written as the breakpoints themselves with the `- 1` derived, because hand-typed 839 and 1199 would be
// two more numbers to keep in step for no benefit.
const BREAKPOINT = { md: 840, lg: 1200 } as const;

const MOBILE = `(max-width: ${BREAKPOINT.md - 1}px)`;
const TABLET = `(min-width: ${BREAKPOINT.md}px) and (max-width: ${BREAKPOINT.lg - 1}px)`;

// A HEIGHT edge, not a width one: whether an information panel can stack its Stops and Services
// sections, or has to fold them into the merged tabbed view that mobile always uses.
//
// Measured, because the stacked view has a hard floor: each pane keeps MAX_LIST_ROWS rows
// (listFloor() = 120px for a mouse, 160 for a finger — see useResizableSecondary) and below that the top
// list is squeezed under it —
// 112px at a 440px viewport, 72px at 400, gone by 320. What it needs depends on the selection's header,
// which varies a lot: a route variant's is 148px and needs ~450px of viewport, while a vehicle's is
// 260px (image, attribute chips, disruption banner) and needs ~530px.
//
// 600 clears the heavier case with room to spare rather than sitting between the two. Material Design 3
// does define height classes and its edge here is 480 — that is the standard number, and it is the
// WRONG one: a vehicle selection is still cramped at 480. Not a Tailwind variant because nothing in CSS
// decides this; the sections are stacked or tabbed by a prop.
const STACK_MIN_HEIGHT = 600;
const TALL = `(min-height: ${STACK_MIN_HEIGHT}px)`;

// The JS twin of the `compact:` variant in app/globals.css — keep the two in step. True when controls are
// sized for a MOUSE: list rows 24px instead of 32, icon buttons 16px instead of 24, text a step down.
//
// Two conditions, because they answer different questions. The width says which layout fits; the pointer
// says how precisely the user can hit things. A touch tablet is wide enough for the side panel and still
// needs finger-sized targets, so density can't just be `md`.
const COMPACT = `(min-width: ${BREAKPOINT.md}px) and (pointer: fine)`;

// ONE MediaQueryList per query for the whole app rather than one per subscriber, because the subscribers
// are the map markers and the list rows — several hundred components between them, all asking the same
// question. Created on first read (never during SSR) and never torn down; only the listener set
// comes and goes.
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

// Read at call time. `fallback` is what SSR sees, and it differs per query — see each caller below.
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

/** Whether controls are currently mouse-sized — THE density switch, for everything CSS can't size.
 *
 *  Read at call time, like getFitPadding, so callers see the live value without threading it through: the
 *  pane floors in useResizableSecondary are measured in whichever row height is actually rendering.
 *
 *  There used to be a second, pointer-only `isTouch()` beside this, on the reasoning that the map markers
 *  should follow the pointer at every width so dragging a desktop window never resized every marker. The
 *  result was a narrow window with a mouse rendering finger-sized rows next to mouse-sized markers, which
 *  is worse than the rebuild it avoided — mobile is a touch layout whatever you happen to be pointing
 *  with. Since !COMPACT is exactly "narrow OR coarse", the two collapse into this one question. */
export const isCompact = () => mediaMatches(COMPACT, true);

/** Reactive read of the above, for the things that have to be REBUILT when it changes.
 *
 *  Two kinds need it. A route badge, because its box and font size are computed in JS from the text it
 *  has to fit (see calculateFontSize), so it can't ride the `compact:` variant the way the row's text
 *  does — rows reach it through useRowIconSize. And the map markers, which are imperative DOM built
 *  inside an effect, so nothing re-renders them on their own. */
export const useCompact = () => useMedia(COMPACT, true);

/** How close a focus gets, for the pointer in use — the target of a point focus and the cap on a bounds
 *  fit alike. See MAP.zoom.focus for the two numbers and why a finger gets the wider one.
 *
 *  A function read at CALL time, like panelWidth and getFitPadding beside it, so a focus fired after the
 *  window changed hands (resized past the breakpoint, a mouse plugged in) uses the scale that matches
 *  what is on screen now rather than whatever was true when the module loaded. */
export const focusZoom = () =>
  MAP.zoom.focus[isCompact() ? "compact" : "roomy"];

// A uniform breathing gap kept between the focused feature and every viewport edge. Each edge's fit
// padding is this gap PLUS whatever panel occupies that edge (nothing on an open edge, the side panel or
// bottom sheet otherwise) — so there are no per-edge magic numbers, just gap + panel extent.
const GAP = 32;

// The panel geometry, in px. This is the JS twin of --panel-gap / --panel-width in app/globals.css: the
// CSS side positions and sizes the panels, this side tells the map how much room they take so a focused
// feature lands in the clear area. They can't share a value — a custom property's declared value is what
// getComputedStyle hands back (a calc() expression, not px) — so keep the two in step by hand; both are
// derived from Tailwind's 0.25rem spacing unit, hence the *4.
// Exported because the bottom sheet positions the chrome riding its top edge in JS (see BottomSheet's
// `aside`) and has to measure the same gap it offsets by.
export const PANEL_GAP = 3 * 4; // --panel-gap  (inset-3)
// --panel-width, which has two values for the same reason everything else does: w-90 (360px) for a
// finger, w-80 (320px) for a mouse. A function, since a fit is computed at call time anyway.
const panelWidth = () => (isCompact() ? 80 : 90) * 4;

// Extent a left side panel occupies (before the gap): its own edge inset plus its width.
const sidePanel = () => PANEL_GAP + panelWidth();

// The floating search bar publishes its measured height here (desktop + tablet). It sits at the TOP of the
// clear band between the side panels — exactly where a fit centres things — so without this a focused
// feature can land underneath it. null when it isn't mounted (mobile, where the search lives in the sheet)
// or while it's FOCUSED: an open results dropdown can be nearly viewport-tall, and reserving that would
// leave no room to fit into. Selecting a result closes it, so the collapsed height is what fits see.
let searchHeight: number | null = null;
export function setSearchHeight(h: number | null) {
  searchHeight = h;
}

// The mobile bottom sheet publishes its live "half" (mid) snap height here — a selection auto-expands
// the sheet to that snap, so it's exactly the vertical room the sheet covers. getFitPadding reads it for
// the mobile bottom padding instead of guessing a viewport fraction (which over-pads on tall phones,
// since the mid snap is only ~5 rows tall). null until the sheet mounts + measures.
let sheetHalfHeight: number | null = null;
const sheetHalfHeightListeners = new Set<() => void>();
export function setSheetHalfHeight(h: number | null) {
  // Only notify on a real change: measure() re-publishes on every background re-render (vehicle polls),
  // and a no-op notify would re-fire the focus re-centre (see useSheetHalfHeight) needlessly.
  if (h === sheetHalfHeight) return;
  sheetHalfHeight = h;
  for (const fn of sheetHalfHeightListeners) fn();
}

// Reactive read of the sheet's live "half" height. A focus effect depends on this so it re-centres when
// the details header finishes computing and republishes a taller/shorter mid height — zeroing the small
// first-fit residual (the fit fires on the first commit, a hair before the header's async lines settle).
// The value is client-only; the SSR snapshot is null (no sheet).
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

// The sheet's CURRENT settled snap height (peek / half / full) — published on settle (not mid-drag). Lets a
// fit centre the feature in the map actually visible above the sheet at the current snap, rather than always
// assuming the mid height: at peek the sheet is short (large clear area), at half it's the mid height. It's
// capped in getFitPadding — at the mid height, so the max snap doesn't reserve the whole screen, and then
// at what the viewport can actually spare, because the mid height can itself have clamped to the max.
// null until the sheet mounts.
let sheetHeight: number | null = null;
const sheetHeightListeners = new Set<() => void>();
export function setSheetHeight(h: number | null) {
  if (h === sheetHeight) return;
  sheetHeight = h;
  for (const fn of sheetHeightListeners) fn();
}
// Reactive read — useVehicleFollow depends on it so the followed vehicle re-centres when the snap changes
// (e.g. the user drags the sheet from half down to peek, opening up more map).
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

// Padding for map fitBounds/fitScreen so the focused feature clears the panels for the CURRENT layout:
//   desktop — floating cards on both sides (clear left + right)
//   tablet  — one left side panel (clear left)
//   mobile  — a bottom sheet covering the lower part of the screen (clear the bottom)
// Read at call time (inside the fit callback), not via the hook, so it always reflects the live viewport
// without threading the mode through every fit.
export function getFitPadding() {
  // Vertical extent the floating search occupies: its own edge inset plus its height, mirroring how
  // sidePanel() is the side panel's inset plus its width. Zero until it has measured (or on mobile).
  const searchExtent = searchHeight != null ? PANEL_GAP + searchHeight : 0;
  // Cards on both sides (clear left + right) and the search along the top; bottom is open. Also the SSR
  // fallback.
  const desktop = {
    top: searchExtent + GAP,
    bottom: GAP,
    left: sidePanel() + GAP,
    right: sidePanel() + GAP,
  };
  if (typeof window === "undefined") return desktop;
  if (window.matchMedia(MOBILE).matches) {
    // Sheet on the bottom; every other edge is open. Reserve the sheet's CURRENT snap height so the feature
    // centres in the map actually visible above it — but capped at the mid height, so the max/full snap
    // doesn't reserve the whole screen (we don't fit against full — see setSheetHeight). Falls back to a
    // rough fraction before the sheet has measured.
    const half = sheetHalfHeight ?? Math.round(window.innerHeight * 0.45);
    // Capped at the mid height so the max snap doesn't reserve the whole screen — and then capped AGAIN
    // so that the padding always leaves a band of map to fit into. The first cap alone silently fails
    // when the mid height has itself clamped to the max: measured on a 440px phone with a vehicle
    // selected, mid and max were both ~406px, so this asked for 32 + 406 + 32 = 470px of padding inside
    // a 440px viewport. That is not a fit, and the map panned for no reason.
    const usable = window.innerHeight - 3 * GAP;
    const reserve = Math.max(0, Math.min(sheetHeight ?? half, half, usable));
    return { top: GAP, bottom: reserve + GAP, left: GAP, right: GAP };
  }
  if (window.matchMedia(TABLET).matches)
    // One left side panel, and the search along the top of the band right of it; bottom/right are open.
    return {
      top: searchExtent + GAP,
      bottom: GAP,
      left: sidePanel() + GAP,
      right: GAP,
    };
  return desktop;
}

// The smallest band of visible map worth aiming at: two edge gaps plus room for a marker between them.
// Below this there is nothing to see, so moving the camera only hides the feature somewhere else.
const MIN_MAP_BAND = 3 * GAP;

/** Whether any map remains to fit INTO at the sheet's current snap.
 *
 *  False only on mobile, and only when the sheet has all but covered the viewport. Landscape phones reach
 *  it easily: at 667x375 the maximum sheet height is 345px, so a selection leaves a 30px strip. A fit
 *  there is worse than none — getFitOffset would shift the camera ~139px to centre the feature in a band
 *  the sheet is sitting on top of, so the map pans and the feature ends up hidden rather than shown.
 *
 *  Callers that move the camera in RESPONSE to the sheet's height changing consult this; a fit the user
 *  explicitly asked for (picking a search result, a station badge) still runs, because they have asked to
 *  go somewhere and will drag the sheet down to look. */
export function hasMapRoom(): boolean {
  if (typeof window === "undefined") return true;
  if (!window.matchMedia(MOBILE).matches) return true;
  const covered = sheetHeight ?? sheetHalfHeight ?? 0;
  return window.innerHeight - covered >= MIN_MAP_BAND;
}

// Pixel offset for flyTo/easeTo so a centred feature lands in the SAME clear region fitBounds targets
// (the middle of the space the panels leave) instead of the raw container centre where a panel covers
// it — e.g. above the mobile sheet, or right of the tablet side panel. Derived from the fit padding: the
// clear area's centre sits (left−right)/2, (top−bottom)/2 pixels from the container centre.
export function getFitOffset(): [number, number] {
  const { top, bottom, left, right } = getFitPadding();
  return [(left - right) / 2, (top - bottom) / 2];
}

/** Whether there is vertical room to STACK an information panel's sections instead of tabbing them.
 *
 *  Mobile ignores this and always tabs: the sheet's snap heights are measured against the tabbed layout
 *  (halfExtra is built from PANE_FLOOR_MOBILE), so stacking on a tall phone would change what the mid
 *  snap means. See ResponsiveLayout. */
export function useTallEnough(): boolean {
  // Deterministic first render (matches SSR) → corrected on mount, so no hydration mismatch. True by
  // default: the desktop fallback assumes room, same as useLayoutMode assumes "desktop".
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
  // Deterministic first render (matches SSR) → corrected on mount, so no hydration mismatch.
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
