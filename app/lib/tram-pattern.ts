import React from "react";

// The selected tram's CORRECTED stop pattern, published by the info panel and read by the stop layer.
//
// Both sides need it, but they derive their stops independently: the panel builds the timeline from
// stop_times + TramTracker (see applyTramTrackerPattern), while app/map/stops.tsx fetches the trip's
// stop_times itself to filter the map's stop layer. Without a channel the map would keep drawing the
// static pattern the panel has just corrected — showing stops the tram doesn't serve, and omitting ones
// it does.
//
// Published rather than passed because only the PANEL can compute it: the correction is gated on the
// TramTracker run actually matching the selected trip (route + direction), and the panel is what holds
// that comparison. The same publish/subscribe shape the sheet heights use in useLayoutMode — one writer,
// any number of readers, no provider to thread through the tree.
//
// `token` scopes the value to the selection it was computed for, so a stale pattern can't be applied to
// the next one; readers compare it against their own selection before using `stopIds`.
type TramPattern = { stopIds: string[]; token: string } | null;

let pattern: TramPattern = null;
const listeners = new Set<() => void>();

export function setTramPattern(next: TramPattern) {
  // Reference-compare the ids so a re-render publishing an equal pattern doesn't wake every reader (the
  // panel recomputes the timeline on each TramTracker poll, most of which change nothing).
  if (
    pattern?.token === next?.token &&
    pattern?.stopIds.length === next?.stopIds.length &&
    (!pattern ||
      !next ||
      pattern.stopIds.every((id, i) => id === next.stopIds[i]))
  )
    return;
  pattern = next;
  for (const fn of listeners) fn();
}

/** The published pattern, or null. Client-only; the SSR snapshot is null. */
export function useTramPattern(): TramPattern {
  return React.useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => pattern,
    () => null,
  );
}
