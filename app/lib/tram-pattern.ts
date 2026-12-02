import React from "react";

// The selected tram's TramTracker-corrected stop pattern, published by the info panel for the stop
// layer (app/map/stops.tsx), which would otherwise draw the static stop_times the panel just corrected.
// Only the panel can compute it: the correction is gated on the TramTracker run matching the selected
// trip.
//
// `token` scopes the value to the selection it was computed for; readers compare it with their own
// before using `stopIds`.
type TramPattern = { stopIds: string[]; token: string } | null;

let pattern: TramPattern = null;
const listeners = new Set<() => void>();

export function setTramPattern(next: TramPattern) {
  // Skip an equal pattern so it doesn't wake every reader: the panel republishes on each TramTracker
  // poll, and most change nothing.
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
