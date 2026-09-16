import { Loader2, Locate, LocateFixed, LocateOff } from "lucide-react";
import React from "react";
import {
  startLocating,
  stopLocating,
  useLocation,
} from "../hooks/useGeolocation";
import { PANEL_GAP } from "../hooks/useLayoutMode";
import { cn } from "../lib/cn";
import { MapContext } from "../map/maps";

/** The locate button — the app's only way in to the GPS.
 *
 *  One control with three meanings, which is how every map does it, so the icon has to carry the state:
 *    off / denied / unavailable → press to arm (this is what triggers the permission prompt)
 *    locating                   → waiting on a first fix; a press cancels
 *    tracking, camera armed     → the dot is being followed; a press turns the GPS off
 *    tracking, camera let go    → the user has panned away; a press re-centres without re-prompting
 *
 *  `denied` stays pressable on purpose. The browser won't prompt again, so the press can't succeed
 *  today — but the user who just unblocked us in site settings has no other way to tell us, and a dead
 *  control gives them nothing to press. The label says what happened either way.
 *
 *  Where it SITS is not this component's business: it's handed to BottomSheet as its `aside` on mobile,
 *  which rides it above the sheet's top edge. */
export function LocateFab() {
  const { following, status } = useLocation();

  const { glyph, label } =
    status === "denied"
      ? { glyph: LocateOff, label: "Location access is blocked" }
      : status === "unavailable"
        ? { glyph: LocateOff, label: "Location is unavailable" }
        : status === "locating"
          ? { glyph: Loader2, label: "Finding your location" }
          : following
            ? { glyph: LocateFixed, label: "Stop showing my location" }
            : status === "tracking"
              ? { glyph: Locate, label: "Centre on my location" }
              : { glyph: Locate, label: "Show my location" };
  const Glyph = glyph;

  return (
    <button
      aria-label={label}
      aria-pressed={following}
      // size-12: the 48px touch target a floating map control needs, and the standard FAB size. Solid,
      // like the sheet it rides above rather than the glass side panels — it sits over a busy map at
      // thumb height, where translucency costs legibility for nothing.
      className="pointer-events-auto flex size-12 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      onClick={() => (following ? stopLocating() : startLocating())}
      title={label}
      type="button"
    >
      <Glyph
        className={cn(
          "size-6",
          status === "locating" && "animate-spin",
          // Blue only while the camera is actually on the dot — the tint is the "you are centred"
          // signal, so a press that re-centres has to visibly change something.
          following && status === "tracking" && "text-safety-blue",
        )}
      />
    </button>
  );
}

// The button's own height — `size-12` on the button below. A constant rather than a measurement because
// it is OUR css two dozen lines away, unlike the credit strip, which belongs to MapLibre.
const FAB_SIZE = 48;

/** The locate button for the two PANEL layouts — tablet and desktop — floating at the map's
 *  bottom-right corner. (Mobile's rides the sheet's top edge instead; see BottomSheet's `aside`.)
 *
 *  Two things move it, both measured, because both are questions about rendered content:
 *
 *  UP, clear of the map's own credit. MapLibre puts its attribution in exactly this corner — inside the
 *  map container, so under our chrome — and it has to stay readable: it is the OpenFreeMap /
 *  OpenMapTiles / OpenStreetMap credit, not decoration. Its height is MapLibre's CSS's business (one
 *  line here, a 24px expander when the map is narrow), so the button stacks above whatever that strip
 *  currently is rather than above a number copied out of their stylesheet.
 *
 *  LEFT by one panel, but only when the desktop selection panel actually reaches down far enough to
 *  crowd the corner. The card is in normal flow under PANEL_MAX_HEIGHT, so its height is its content's:
 *  a long stop list fills the right edge and leaves nothing to sit in, while a short selection on a tall
 *  screen leaves the corner free — and then the button should stay in it. Tablet has no right panel at
 *  all, so `panel` is null there and this never fires.
 *
 *  THE TIMING IS THE WHOLE DIFFICULTY, and both of its failure modes have been shipped here:
 *
 *   - Measuring only from a ResizeObserver put the answer a frame late, because an observer reports the
 *     layout it has already happened — so the button visibly hesitated after every selection. The fix is
 *     the unconditional layout effect below: a selection changes the panel in the same commit that
 *     re-renders this component, so reading the panel THERE lands the button on the same frame the panel
 *     appears. The observers are for the height moving without a re-render of the layout — the panel's
 *     own lists loading, the credit reflowing.
 *   - Taking the panel as a ref meant binding the observer to whichever element existed when the effect
 *     ran, and the desktop/tablet breakpoint REPLACES that element. One crossing left us watching a
 *     detached node, after which clearing the selection went unnoticed and the button sat shifted with
 *     nothing beside it, stranded mid-map. It takes the element itself instead — state in the layout, so
 *     a new element is a new render and a new observer. Same shape as SearchPortal's `target`. */
export function FloatingLocateFab({
  panel,
}: {
  /** The desktop right-hand panel column, whose reach down the screen decides whether the corner is
   *  free. Null on tablet (there is no such column) and zero-height when nothing is selected — both of
   *  which read as "the corner is the map's". */
  panel: HTMLDivElement | null;
}) {
  const { map } = React.useContext(MapContext);
  const boxRef = React.useRef<HTMLDivElement>(null);

  // `map` is read so this re-runs once it exists: the attribution is MapLibre's DOM, and it isn't there
  // until the map is constructed — which happens in an effect in the PARENT, and a child's effects run
  // first.
  const credit = map
    ? document.querySelector<HTMLElement>(".maplibregl-ctrl-bottom-right")
    : null;

  // Positioned imperatively, the same way the sheet positions the mobile one (see BottomSheet's
  // `apply`): this is a placement computed FROM layout and written back to it, so routing it through
  // state would mean a second render pass for every measurement — and a React-managed `style` would
  // then fight these writes on any unrelated re-render.
  const place = React.useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    const creditBox = credit?.getBoundingClientRect();
    // How much of the bottom edge the map's own controls occupy. Zero when the corner is empty —
    // MapLibre keeps the container whether or not it holds anything.
    const credited = creditBox?.height
      ? Math.max(0, window.innerHeight - creditBox.top)
      : 0;
    const bottom = PANEL_GAP + credited;
    // Room in the corner only if the panel stops a full gap clear of where the button's top would be.
    const panelBottom = panel?.getBoundingClientRect().bottom ?? 0;
    const shifted =
      panelBottom + PANEL_GAP > window.innerHeight - bottom - FAB_SIZE;
    box.style.bottom = `${bottom}px`;
    // The same expression the floating search uses to clear a side panel: the panel's own edge inset,
    // its width, then a gap. Left as a calc so the width still follows the density switch.
    box.style.right = shifted
      ? "calc(var(--panel-width) + 2 * var(--panel-gap))"
      : `${PANEL_GAP}px`;
  }, [credit, panel]);

  // Every commit, before paint — see the note above. No dependency array on purpose.
  React.useLayoutEffect(place);

  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(place);
    for (const element of [panel, credit])
      if (element) observer.observe(element);
    // Both tests are against the viewport's own height, which nothing observes.
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [place, panel, credit]);

  return (
    // No transition. The button and the panel move for the same reason at the same instant, so animating
    // one of them means watching it travel across the other.
    <div className="pointer-events-none absolute z-10" ref={boxRef}>
      <LocateFab />
    </div>
  );
}
