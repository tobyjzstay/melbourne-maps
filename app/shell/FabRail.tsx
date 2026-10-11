import React from "react";
import { PANEL_GAP } from "../hooks/useLayoutMode";
import { CompassFab } from "./CompassFab";
import { LocateFab } from "./LocateFab";
import { MapAttribution } from "./MapAttribution";

// A FLOOR for the rail's height — one `size-12` button — used to work out whether the bottom-right
// corner still has room. It used to BE the height, as a constant rather than a measurement "because it
// is OUR css, one file away", and that held while the rail was one button. It is two now (the compass
// sits above the locate button), so `place` measures the rail itself and falls back to this only before
// the first layout.
const RAIL_HEIGHT = 48;

// Write a height onto an element we did not render, or clear it with "". A module-level helper because
// these are DOM nodes reached through a prop, and the lint rules rightly object to a component writing
// through its own props — the element arrives here as an ordinary argument instead.
function setHeight(element: HTMLElement | null, height: string) {
  if (element) element.style.height = height;
}

/** The app's floating map buttons, as ONE row so that every layout places them as one thing.
 *
 *  Order is the point: the locate button is the primary action and keeps the outside corner, where a
 *  thumb reaches it; the map's attribution sits inboard of it. Adding a third control means adding it
 *  here, and both placements below get it for free. */
export function FabRail() {
  return (
    // items-end: the buttons are different sizes and this rail is pinned to a bottom edge (the viewport's
    // or the sheet's), so they line up along that edge rather than through their middles.
    <div className="flex items-end gap-2">
      <MapAttribution />
      {/* Stacked, with the compass ABOVE: the locate button is the primary action and keeps the bottom
          of the column, nearest a thumb. */}
      <div className="flex flex-col items-end gap-2">
        <CompassFab />
        <LocateFab />
      </div>
    </div>
  );
}

/** The rail for the two PANEL layouts — tablet and desktop — floating at the map's bottom-right corner.
 *  (Mobile's rides the sheet's top edge instead; see BottomSheet's `aside`.)
 *
 *  It moves LEFT by one panel when the desktop selection panel reaches down far enough to crowd the
 *  corner. The card is in normal flow under PANEL_MAX_HEIGHT, so its height is its content's: a route's
 *  stop list fills the right edge and leaves nothing to sit in (1267px of a 1279px viewport, measured),
 *  while a stop's departures board (319px) or a vehicle's card (120px) leaves the corner free — and then
 *  the rail should stay in it. Tablet has no right panel at all, so `panel` is null there and this never
 *  fires.
 *
 *  AND WHEN IT MOVES, IT HANDS THE CORNER OVER: the panel is filled to the full height rather than left
 *  stopping a few dozen pixels above the bottom. Those two are one decision — who owns the bottom-right
 *  corner — so they are made together here rather than measured twice and allowed to disagree. The gap
 *  is real but narrow: a panel only crowds the rail once its bottom is within the rail's own height of
 *  the edge, so the fill is worth at most ~60px (34px in the case that prompted it).
 *
 *  THE TIMING IS THE WHOLE DIFFICULTY, and both of its failure modes have been shipped here:
 *
 *   - Measuring only from a ResizeObserver put the answer a frame late, because an observer reports a
 *     layout that has already happened — so the rail visibly hesitated after every selection. Hence the
 *     unconditional layout effect below: a selection changes the panel in the same commit that
 *     re-renders this, so reading the panel THERE lands the rail on the same frame the panel appears.
 *     The observer is for the height moving WITHOUT a re-render of the layout — the panel's own lists
 *     loading in.
 *   - Taking the panel as a ref meant binding the observer to whichever element existed when the effect
 *     ran, and the desktop/tablet breakpoint REPLACES that element. One crossing left us watching a
 *     detached node, after which clearing the selection went unnoticed and the rail sat shifted with
 *     nothing beside it, stranded mid-map. It takes the element itself instead — state in the layout, so
 *     a new element is a new render and a new observer. Same shape as SearchPortal's `target`. */
export function FloatingFabRail({
  panel,
}: {
  /** The desktop right-hand panel column, whose reach down the screen decides whether the corner is
   *  free. Null on tablet (there is no such column) and zero-height when nothing is selected — both of
   *  which read as "the corner is the map's". */
  panel: HTMLDivElement | null;
}) {
  const boxRef = React.useRef<HTMLDivElement>(null);

  // Positioned imperatively, the same way the sheet positions the mobile rail (see BottomSheet's
  // `apply`): this is a placement computed FROM layout and written back to it, so routing it through
  // state would mean a second render pass per measurement — and a React-managed `style` would then
  // fight these writes on any unrelated re-render.
  const place = React.useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    // The panel's own card, which is what a fill has to stretch — the column around it is only a slot.
    const card = (panel?.firstElementChild ?? null) as HTMLElement | null;
    // Undo any fill BEFORE measuring. A filled panel is exactly as tall as the space we gave it, so
    // measuring it would only ever confirm our own last answer: the rail could never come back, and a
    // short selection opened after a tall one would stay stretched for as long as the layout lived.
    // Every measurement here is therefore of the panel's NATURAL height. Assigning "" to a property
    // that is already empty is a no-op, so this only costs a reflow on commits where we had filled.
    setHeight(panel, "");
    setHeight(card, "");
    // Room in the corner only if the panel stops a full gap clear of where the rail's top would be.
    const panelBottom = panel?.getBoundingClientRect().bottom ?? 0;
    // Measured, not assumed — the compass makes the rail two buttons tall while the map is turned.
    const railHeight = box.offsetHeight || RAIL_HEIGHT;
    const shifted =
      panelBottom + PANEL_GAP > window.innerHeight - PANEL_GAP - railHeight;
    if (shifted && panel && card) {
      // The rail has given up the corner, so the panel takes it. Written here rather than through a
      // `fill` prop because the answer is only known after layout: routing it back through React would
      // re-render the panel a frame later, and the frame in between is the one where the two of them
      // overlap. The height is PANEL_MAX_HEIGHT's twin, so the card's own cap still bounds it.
      setHeight(panel, `${window.innerHeight - 2 * PANEL_GAP}px`);
      setHeight(card, "100%");
    }
    // The same expression the floating search uses to clear a side panel: the panel's own edge inset,
    // its width, then a gap. Left as a calc so the width still follows the density switch.
    box.style.right = shifted
      ? "calc(var(--panel-width) + 2 * var(--panel-gap))"
      : `${PANEL_GAP}px`;
  }, [panel]);

  // Every commit, before paint — see the note above. No dependency array on purpose.
  React.useLayoutEffect(place);

  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(place);
    if (panel) observer.observe(panel);
    // The test is against the viewport's own height, which nothing observes.
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [place, panel]);

  return (
    // No transition. The rail and the panel move for the same reason at the same instant, so animating
    // one of them means watching it travel across the other.
    <div
      // max-w keeps the rail inside the same edge inset everything else respects: its own right inset,
      // and one more on the left for the credit to stop at instead of the screen edge. A percentage of
      // the app container, so it needs no arithmetic about the buttons in it.
      className="pointer-events-none absolute bottom-(--panel-gap) z-10 max-w-[calc(100%-2*var(--panel-gap))]"
      ref={boxRef}
    >
      <FabRail />
    </div>
  );
}
