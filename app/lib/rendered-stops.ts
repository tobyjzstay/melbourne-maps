import React from "react";

// Which stops the map is currently drawing, published by the stop layer and read by the debug overlays.
//
// They annotate stops: the TramTracker circles sit beside them, the dashed links tie the two coordinates
// together, and the sweep rings ring them. Drawing any of that for a stop the map is not drawing leaves
// it hanging in empty space — so the overlays follow this rather than guessing from the toggles, which
// cannot see the narrowing a selection applies.
//
// `null` is the BROWSE set: every stop whose mode has a visible route, which is too big to enumerate and
// does not need to be — the overlays' own mode and zoom rules already match it. A Set is the narrowed
// case (a selected route's stops, or none at all when stops are switched off).
export type RenderedStops = Set<string> | null;

let rendered: RenderedStops = null;
const listeners = new Set<() => void>();

export function setRenderedStops(next: RenderedStops) {
  // Compare by size and membership: the stop layer republishes on every selection render, and waking the
  // overlays for an equal set would rebuild their sources for nothing.
  if (
    rendered === next ||
    (rendered != null &&
      next != null &&
      rendered.size === next.size &&
      [...rendered].every((id) => next.has(id)))
  )
    return;
  rendered = next;
  for (const fn of listeners) fn();
}

/** The stops on screen, or null for "the browse set". Client-only; the SSR snapshot is null. */
export function useRenderedStops(): RenderedStops {
  return React.useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => rendered,
    () => null,
  );
}
