import React from "react";

// Which responsive layout the panels use. Breakpoints: <768 mobile, 768–1023 tablet, ≥1024 desktop
// (Tailwind md / lg). Desktop keeps the two floating cards; tablet merges them into one side panel;
// mobile merges them into a drag-up bottom sheet.
export type LayoutMode = "mobile" | "tablet" | "desktop";

const MOBILE = "(max-width: 767px)";
const TABLET = "(min-width: 768px) and (max-width: 1023px)";

// Horizontal room a side panel needs cleared: left-3 margin (12) + w-80 panel (320) + a gap (16).
const SIDE_PANEL = 12 + 320 + 16;

// Padding for map fitBounds/fitScreen so the focused feature clears the panels for the CURRENT layout:
//   desktop — floating cards on both sides (clear left + right)
//   tablet  — one left side panel (clear left)
//   mobile  — a bottom sheet covering the lower part of the screen (clear the bottom)
// Read at call time (inside the fit callback), not via the hook, so it always reflects the live viewport
// without threading the mode through every fit.
export function getFitPadding() {
  if (typeof window === "undefined")
    return { top: 80, bottom: 80, left: SIDE_PANEL, right: SIDE_PANEL };
  if (window.matchMedia(MOBILE).matches)
    return {
      top: 60,
      // Roughly the sheet's "half" height — a selection auto-expands it to there.
      bottom: Math.round(window.innerHeight * 0.45),
      left: 24,
      right: 24,
    };
  if (window.matchMedia(TABLET).matches)
    return { top: 80, bottom: 80, left: SIDE_PANEL, right: 80 };
  return { top: 80, bottom: 80, left: SIDE_PANEL, right: SIDE_PANEL };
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
