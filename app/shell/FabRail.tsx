import React from "react";
import { PANEL_GAP } from "../hooks/useLayoutMode";
import { CompassFab } from "./CompassFab";
import { LocateFab } from "./LocateFab";
import { MapAttribution } from "./MapAttribution";

// A floor for the rail's height (one `size-12` button), used only before the first layout; `place`
// measures the rail itself.
const FALLBACK_RAIL_HEIGHT = 48;

// Module-level because these are DOM nodes reached through a prop, and the lint rules object to a
// component writing through its own props.
function setHeight(element: HTMLElement | null, height: string) {
  if (element) element.style.height = height;
}

/** The floating map buttons as one row, so every layout places them as one thing. The locate button
 *  keeps the outside corner, nearest a thumb; the attribution sits inboard of it. */
export function FabRail() {
  return (
    // items-end: the buttons differ in size and the rail is pinned to a bottom edge.
    <div className="flex items-end gap-2">
      <MapAttribution />
      <div className="flex flex-col items-end gap-2">
        <CompassFab />
        <LocateFab />
      </div>
    </div>
  );
}

/** The rail for the tablet and desktop layouts, at the map's bottom-right corner (mobile's rides the
 *  sheet's top edge; see BottomSheet's `aside`).
 *
 *  It moves left by one panel when the desktop selection panel reaches far enough down to crowd the
 *  corner (a route's stop list: 1267px of a 1279px viewport; a stop board or vehicle card leaves it
 *  free), and then the panel is filled to full height. One decision, who owns the corner, made in one
 *  place so the two can't disagree.
 *
 *  Timing: a ResizeObserver alone lands a frame late (the rail hesitated after every selection), so an
 *  unconditional layout effect measures in the same commit; the observer covers the panel's lists
 *  loading in. The panel is taken as an element, not a ref, because the desktop/tablet breakpoint
 *  replaces it and a ref-bound observer watched a detached node (same shape as SearchPortal's
 *  `target`). */
export function FloatingFabRail({
  panel,
}: {
  /** The desktop right-hand panel column. Null on tablet and zero-height with nothing selected; both
   *  leave the corner to the map. */
  panel: HTMLDivElement | null;
}) {
  const boxRef = React.useRef<HTMLDivElement>(null);

  // Imperative, like BottomSheet's `apply`: computed from layout and written back to it, so state would
  // cost a second render per measurement and a React-managed `style` would fight these writes.
  const place = React.useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    // The card is what a fill stretches; the column around it is only a slot.
    const card = (panel?.firstElementChild ?? null) as HTMLElement | null;
    // Undo any fill before measuring: a filled panel only confirms our last answer, so the rail could
    // never come back. Assigning "" to an empty property is a no-op.
    setHeight(panel, "");
    setHeight(card, "");
    const panelBottom = panel?.getBoundingClientRect().bottom ?? 0;
    // Measured: the compass makes the rail two buttons tall.
    const railHeight = box.offsetHeight || FALLBACK_RAIL_HEIGHT;
    const shifted =
      panelBottom + PANEL_GAP > window.innerHeight - PANEL_GAP - railHeight;
    if (shifted && panel && card) {
      // Not a `fill` prop: the answer is known only after layout, and a React round trip leaves a frame
      // where the two overlap. PANEL_MAX_HEIGHT's twin, so the card's own cap still bounds it.
      setHeight(panel, `${window.innerHeight - 2 * PANEL_GAP}px`);
      setHeight(card, "100%");
    }
    // As the floating search clears a side panel; a calc so the width follows the density switch.
    box.style.right = shifted
      ? "calc(var(--panel-width) + 2 * var(--panel-gap))"
      : `${PANEL_GAP}px`;
  }, [panel]);

  // Every commit, before paint (see the note above): no dependency array on purpose.
  React.useLayoutEffect(place);

  React.useLayoutEffect(() => {
    const observer = new ResizeObserver(place);
    if (panel) observer.observe(panel);
    // The test is against the viewport's height, which nothing observes.
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [place, panel]);

  return (
    // No transition: the rail and panel move at the same instant, so animating one shows it crossing
    // the other.
    <div
      // Keeps the rail within the edge inset on both sides, so the credit stops short of the screen edge.
      className="pointer-events-none absolute bottom-(--panel-gap) z-10 max-w-[calc(100%-2*var(--panel-gap))]"
      ref={boxRef}
    >
      <FabRail />
    </div>
  );
}
