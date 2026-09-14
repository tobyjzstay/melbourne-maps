"use client";

import React from "react";
import { createPortal } from "react-dom";
import { SearchBar } from "../filters/SearchBar";

/** The portal's host node. `contents` so it adds no box of its own: the search lays out exactly as if it
 *  were a direct child of the slot, whatever that slot's flex rules are. */
function makeContainer(): HTMLDivElement | null {
  if (typeof document === "undefined") return null;
  const element = document.createElement("div");
  element.style.display = "contents";
  return element;
}

/**
 * The app's ONE search, rendered once and moved to wherever the current layout wants it.
 *
 * The problem this solves: the search appears in two places by design — a floating card on tablet and
 * desktop, and inside the bottom sheet on mobile (above the peek marker, so it stays visible at the
 * smallest snap, and focusing it raises the sheet to full). Those are different DOM parents, so rendering
 * a SearchBar at each site meant two component instances, and crossing the mobile breakpoint destroyed
 * one and created the other. Everything it held died with it: the query, the category, the highlighted
 * row, and the built search index over the whole stop/route map.
 *
 * Why a portal, and why the container is made by hand: a portal's children survive only while its
 * container is the SAME object. React 19's reconciler reuses a portal fiber on
 * `containerInfo === prevDebugInfo.containerInfo` and otherwise runs deleteRemainingChildren — so
 * `createPortal(tree, currentSlot)` would unmount on every layout change, which is the very thing we are
 * trying to stop. Instead the container is created once, here, and never replaced; what moves is that
 * node's position in the document. React keeps rendering into the same element and never learns that its
 * parent changed, so the component is not remounted and its state is simply still there.
 *
 * The cost is one imperative appendChild. That is the trade: React has no way to express "same element,
 * different parent", and the alternatives are worse — duplicating the component (what we had), lifting
 * its state out (papering over the remount rather than fixing it), or moving the mobile search out of the
 * sheet (losing the peek/raise behaviour it exists for).
 */
export function SearchPortal({
  target,
  focused,
  setFocused,
  fill,
  className,
  barRef,
}: {
  /** Forwarded to SearchBar's input row, which FloatingSearch measures for the map's fit padding. */
  barRef?: React.Ref<HTMLDivElement>;
  className?: string;
  /** Results fill the available height (the mobile sheet) rather than a bounded dropdown. */
  fill?: boolean;
  focused: boolean;
  setFocused: (value: boolean) => void;
  /** The slot the current layout wants the search in. Null while no layout offers one (between renders,
   *  or a mode that has no search — the search then simply isn't in the document, still mounted). */
  target: HTMLElement | null;
}) {
  // One container for the life of the component, created by a lazy useState initialiser so it happens
  // exactly once and never during an effect. Guarded because this renders on the server too, where there
  // is no document; nothing is lost by returning null there, since the portal's content goes into a
  // detached node and never contributed to the server HTML — so there is no hydration mismatch to make.
  const [container] = React.useState(makeContainer);

  // Move it to the current slot. This is the whole trick: the portal's container never changes, so React
  // never reconciles it away; only the node's position in the document moves.
  //
  // No target means no slot is on offer, and then the node has to come OUT of the document. Leaving it
  // where it was is not the same as it disappearing: React reconciles by position and element type, so
  // when the filter panel swaps its mode list for a drill page, the slot <div> is reused as some other
  // <div> in the new tree rather than removed — and this container, which React knows nothing about,
  // stayed inside it. The search went on showing on the drill page, 700px up the sheet from where it
  // had been.
  //
  // Detaching is not remounting: `container` is the same object either way, so the portal's fiber and
  // everything SearchBar holds (query, category, the built index) survive being out of the document.
  React.useEffect(() => {
    if (!container) return;
    if (target) target.appendChild(container);
    else container.remove();
    // Deliberately no cleanup on a target CHANGE: the next target adopts the node, and appendChild moves
    // rather than copies, so removing it here would blank the search for a frame on every layout change.
  }, [container, target]);

  if (!container) return null;
  return createPortal(
    <SearchBar
      barRef={barRef}
      className={className}
      fill={fill}
      focused={focused}
      setFocused={setFocused}
    />,
    container,
  );
}
