import React from "react";

// The app's clock. Everything that asks "what time is it?" for the user goes through here rather than
// `Date.now()`, so the debug time-travel picker (app/hooks/useHistory.ts) moves all of it at once. Without
// it a stop timeline marked every stop passed and a "last updated" badge read two days, over markers placed
// seconds apart.
//
// Module-level rather than in the History context because the marker layer writes its age badges straight
// to the DOM, outside any render. `useNow` keeps ticking while frozen, so clearing the picker snaps back to
// real time.
//
// Deliberately not routed through here:
//  · Durations we own (a fetch's elapsed time, a cache's age, a poll's backoff): freezing them would hang
//    them.
//  · Disruption windows (useDisruptions, disruptionWindow): disruptions aren't archived, so judging today's
//    list against a past instant would be less correct, not more.

/** Matches the status dots. */
const DEFAULT_TICK_MS = 30_000;

let frozenAt: number | null = null;
const listeners = new Set<() => void>();

/** Freeze the clock at an instant, or `null` to run live again. Only useHistory, which owns the picker,
 *  writes. */
export function setClockFrozenAt(at: number | null): void {
  if (at === frozenAt) return;
  frozenAt = at;
  for (const listener of listeners) listener();
}

/** The instant the app is showing. Use this instead of `Date.now()` for anything the user sees. */
export function appNow(): number {
  return frozenAt ?? Date.now();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The frozen instant, or null when the clock is live. Re-renders on a change. */
export function useFrozenAt(): number | null {
  return React.useSyncExternalStore(
    subscribe,
    () => frozenAt,
    () => null, // the server always renders live
  );
}

/**
 * `appNow()` as a re-rendering value. Pick the interval from what the caller shows (a seconds badge wants
 * 1s, a status dot is happy at 30s); what is shared is the answer, not the timer.
 */
export function useNow(intervalMs: number = DEFAULT_TICK_MS): number {
  const frozen = useFrozenAt();
  const [tick, setTick] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return frozen ?? tick;
}
