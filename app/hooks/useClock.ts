import React from "react";

// The app's clock.
//
// Everything that asks "what time is it?" for the USER — is this service running, has this vehicle been
// quiet too long, how old is this position — goes through here rather than reading `Date.now()` itself.
// There is one reason: the debug time-travel picker (see app/hooks/useHistory.ts) shows the map as it was at a
// past instant, and a component still reading the wall clock then answers a different question from the
// one beside it. That was visible before this existed — a stop timeline marking every stop as passed and
// a "last updated" badge reading two days, over markers that had been placed seconds apart.
//
// Held at module level rather than in the History context because two of its readers are not React: the
// marker layer writes its age badges straight to the DOM on a shared interval, outside any render. A
// context cannot reach them; `appNow()` can.
//
// Frozen time does NOT stop the tick. `useNow` keeps its interval running while the clock is frozen, so
// clearing the picker snaps straight back to the real time instead of showing whatever the wall clock
// said when time travel began.
//
// NOT routed through here, deliberately:
//  · Anything measuring a DURATION we own — a fetch's elapsed time, a cache's age, a poll's backoff.
//    Those are about this process, not about the moment being shown, and freezing them would hang them.
//  · Disruption windows (useDisruptions, disruptionWindow). Disruptions are fetched live and are not
//    archived, so judging today's list against a past instant would be less correct, not more.

/** Default cadence for a clock nothing more specific is needed for — matches the status dots. */
const DEFAULT_TICK_MS = 30_000;

let frozenAt: number | null = null;
const listeners = new Set<() => void>();

/**
 * Freeze the clock at an instant, or `null` to run live again.
 *
 * Called only by useHistory, which owns the picker. Everything else reads.
 */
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
 * The app clock as a re-rendering value: `appNow()`, refreshed every `intervalMs`.
 *
 * Pick the interval from what the caller actually shows — a badge counting seconds wants 1s, a "is this
 * service mid-run" dot is happy at 30s. Each caller keeps its own interval, as they did before this was
 * centralised; what is shared is the answer, not the timer.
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
