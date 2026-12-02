import React from "react";

// Which stops the map is drawing, published by the stop layer for the debug overlays, which annotate
// stops and would otherwise hang in empty space. The toggles can't see the narrowing a selection
// applies.
//
// `null` is the browse set (every stop whose mode has a visible route), which the overlays' own mode and
// zoom rules already match. A Set is the narrowed case (a selected route's stops, or none when stops are
// off).
export type RenderedStops = Set<string> | null;

let rendered: RenderedStops = null;
const listeners = new Set<() => void>();

export function setRenderedStops(next: RenderedStops) {
  // The stop layer republishes on every selection render; an equal set must not wake the overlays to
  // rebuild their sources.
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

/** Client-only; the SSR snapshot is null. */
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
