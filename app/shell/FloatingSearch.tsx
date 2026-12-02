"use client";

import React from "react";
import { Panel } from "../components/Panel";
import { setSearchHeight } from "../hooks/useLayoutMode";

/** The floating search card for tablet and desktop. It renders a slot, not a SearchBar: the one search
 *  instance (owned by ResponsiveLayout) moves into whichever slot the layout offers, so a breakpoint
 *  crossing doesn't destroy it (see SearchPortal). This owns the card and the height the map reserves. */
export function FloatingSearch({
  slotRef,
  barRef,
}: {
  /** The search's input row once it lands in the slot, measured below. */
  barRef: React.RefObject<HTMLDivElement | null>;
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
    // Absolute in both layouts, only the right inset differs (desktop clears a right panel), so one card
    // serves both. The insets size it between the panels; max-w-120 + justify-center centre it. z-1 only
    // has to beat the map; the insets keep it off the panels.
    <div className="pointer-events-none absolute left-[calc(var(--panel-width)+2*var(--panel-gap))] right-(--panel-gap) top-(--panel-gap) z-1 flex justify-center lg:right-[calc(var(--panel-width)+2*var(--panel-gap))]">
      <Panel
        className="pointer-events-auto flex w-full max-w-120 flex-col overflow-hidden"
        flow
      >
        {/* Placed here by SearchPortal; `contents` on its container makes this slot's box the search's. */}
        <div className="flex min-h-0 w-full flex-col" ref={slotRef} />
      </Panel>
    </div>
  );
}
