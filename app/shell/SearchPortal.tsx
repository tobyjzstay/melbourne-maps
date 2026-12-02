"use client";

import React from "react";
import { createPortal } from "react-dom";
import { SearchBar } from "../filters/SearchBar";

/** `contents`, so the search lays out as if it were a direct child of the slot. */
function makeContainer(): HTMLDivElement | null {
  if (typeof document === "undefined") return null;
  const element = document.createElement("div");
  element.style.display = "contents";
  return element;
}

/**
 * The app's one search, rendered once and moved to wherever the layout wants it: a floating card on
 * tablet/desktop, inside the bottom sheet on mobile. Two SearchBar instances meant crossing the
 * breakpoint destroyed the query, category, highlighted row and the built search index.
 *
 * A portal's children survive only while its container is the same object (React 19 reuses the fiber on
 * `containerInfo ===`), so `createPortal(tree, currentSlot)` would remount on every layout change. The
 * container is made once here and only its position in the document moves, with one imperative
 * appendChild.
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
  /** Null while no layout offers a slot; the search is then out of the document but still mounted. */
  target: HTMLElement | null;
}) {
  // Created once, by a lazy initialiser rather than an effect. Null on the server, which loses nothing:
  // the portal renders into a detached node, so it never contributes server HTML.
  const [container] = React.useState(makeContainer);

  // With no target the node must leave the document: React reuses the slot <div> by position (when the
  // filter panel swaps its mode list for a drill page), and the search kept showing on the drill page.
  // Detaching isn't remounting: the same container keeps the portal's fiber and SearchBar's state.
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
