"use client";

import React from "react";
import { Panel } from "../components/Panel";
import { setSearchHeight } from "../hooks/useLayoutMode";

/** The floating search CARD — the surface the search sits on for tablet and desktop. It renders a slot
 *  rather than a SearchBar: the search itself is one instance owned by ResponsiveLayout and moved into
 *  whichever slot the current layout offers, so that crossing a breakpoint doesn't destroy it (see
 *  SearchPortal). This component owns the card and the height the map reserves; not the search. */
export function FloatingSearch({
  slotRef,
  barRef,
}: {
  /** The search's input row, once it lands in the slot — measured below. */
  barRef: React.RefObject<HTMLDivElement | null>;
  /** Receives the element the search should be placed in. */
  slotRef: (element: HTMLDivElement | null) => void;
}) {
  React.useEffect(() => {
    const bar = barRef.current;
    if (!bar) return;

    const publish = () => setSearchHeight(bar.offsetHeight);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(bar);

    return () => {
      observer.disconnect();
      setSearchHeight(null);
    };
    // barRef is filled by the portaled SearchBar, which lands after this component's first commit, so the
    // effect re-runs when the ref object's current changes are announced by the parent's re-render.
  }, [barRef]);

  return (
    // Absolutely positioned in BOTH layouts, with only the right inset differing: tablet has no right
    // panel to clear, desktop does. It used to be a flex child of the desktop panel row and absolute on
    // tablet, which meant two different parents — so ONE card couldn't serve both. The insets shrink it
    // between the panels the same way `flex-1` did, and max-w-120 + justify-center keep it centred.
    //
    // z-1 only has to beat the map (z-0). It never overlaps the panels — the insets clear them — so its
    // order against their z-10 is unobservable.
    <div className="pointer-events-none absolute left-[calc(var(--panel-width)+2*var(--panel-gap))] right-(--panel-gap) top-(--panel-gap) z-1 flex justify-center lg:right-[calc(var(--panel-width)+2*var(--panel-gap))]">
      <Panel
        className="pointer-events-auto flex w-full max-w-120 flex-col overflow-hidden"
        flow
      >
        {/* The search is placed here by SearchPortal. `contents` on its container means this slot's own
            box is the search's box, so the card sizes to it exactly as it did when SearchBar was a
            direct child. */}
        <div className="flex min-h-0 w-full flex-col" ref={slotRef} />
      </Panel>
    </div>
  );
}
