import React from "react";

// Which responsive layout the panels use. Breakpoints: <768 mobile, 768–1023 tablet, ≥1024 desktop
// (Tailwind md / lg). Desktop keeps the two floating cards; tablet merges them into one side panel;
// mobile merges them into a drag-up bottom sheet.
export type LayoutMode = "mobile" | "tablet" | "desktop";

const MOBILE = "(max-width: 767px)";
const TABLET = "(min-width: 768px) and (max-width: 1023px)";

// A uniform breathing gap kept between the focused feature and every viewport edge. Each edge's fit
// padding is this gap PLUS whatever panel occupies that edge (nothing on an open edge, the side panel or
// bottom sheet otherwise) — so there are no per-edge magic numbers, just gap + panel extent.
const GAP = 32;

// Extent a left side panel occupies (before the gap): left-3 margin (12) + w-80 panel (320).
const SIDE_PANEL = 12 + 320;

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
// capped at the mid height in getFitPadding, so the max/full snap doesn't reserve the whole screen (there's
// no meaningful map to centre in then — we just leave the fit as it is at half). null until the sheet mounts.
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
  // Cards on both sides (clear left + right); top/bottom are open. Also the SSR fallback.
  const desktop = {
    top: GAP,
    bottom: GAP,
    left: SIDE_PANEL + GAP,
    right: SIDE_PANEL + GAP,
  };
  if (typeof window === "undefined") return desktop;
  if (window.matchMedia(MOBILE).matches) {
    // Sheet on the bottom; every other edge is open. Reserve the sheet's CURRENT snap height so the feature
    // centres in the map actually visible above it — but capped at the mid height, so the max/full snap
    // doesn't reserve the whole screen (we don't fit against full — see setSheetHeight). Falls back to a
    // rough fraction before the sheet has measured.
    const half = sheetHalfHeight ?? Math.round(window.innerHeight * 0.45);
    const reserve = Math.min(sheetHeight ?? half, half);
    return { top: GAP, bottom: reserve + GAP, left: GAP, right: GAP };
  }
  if (window.matchMedia(TABLET).matches)
    // One left side panel; top/bottom/right are open.
    return { top: GAP, bottom: GAP, left: SIDE_PANEL + GAP, right: GAP };
  return desktop;
}

// Pixel offset for flyTo/easeTo so a centred feature lands in the SAME clear region fitBounds targets
// (the middle of the space the panels leave) instead of the raw container centre where a panel covers
// it — e.g. above the mobile sheet, or right of the tablet side panel. Derived from the fit padding: the
// clear area's centre sits (left−right)/2, (top−bottom)/2 pixels from the container centre.
export function getFitOffset(): [number, number] {
  const { top, bottom, left, right } = getFitPadding();
  return [(left - right) / 2, (top - bottom) / 2];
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
