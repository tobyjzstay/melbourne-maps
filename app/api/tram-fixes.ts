/** Reported tram positions from GTFS-R, published by the vehicle-positions merge for the sweep to read.
 *
 *  Same shape as tram-boards, and for the same reason: the merge imports the sweep (for its trip
 *  assignments), so the sweep cannot import the merge back. The data flows by publication instead.
 *
 *  Why the sweep wants these at all: a reported position is an INDEPENDENT measurement of how far along
 *  its run a tram is, and the sweep's own estimate is an interpolation between two predicted times. The
 *  difference between them is drift — the same quantity planOffset measures from a board sighting, in
 *  metres instead of seconds — so it can be fed back into the plan's clock. See applyPositionDrift. */
export type TramFix = {
  /** The fix's OWN timestamp, not when we received it. Fixes reach us behind the clock — median 27s,
   *  p90 106s — so anything comparing an estimate against one has to compare at this instant. */
  at: number;
  /** Degrees. Present on essentially every tram entry, but DERIVED from displacement rather than
   *  reported: the tram feed carries no heading of its own (see deriveBearings). Absent when neither the
   *  wire nor the displacement could supply one — never 0-as-unset, which the serialiser is careful about. */
  bearing: number | null;
  lat: number;
  lon: number;
};

/** Pinned to globalThis, not module scope.
 *
 *  The background poller (started from instrumentation.ts) and the route handlers get SEPARATE copies of
 *  this module under Turbopack, so a plain module-level Map meant the poller published fixes into an
 *  instance the sweep never read: measured, the correction fired 0 times a cycle until a request happened
 *  to run the merge inside the handler's copy, and then 85. Pinning the store makes it one map whichever
 *  copy writes it. The same hazard is noted against the sweep's own `tracks`. */
const globalStore = globalThis as typeof globalThis & {
  __tramFixes?: Map<string, TramFix>;
};
const fixes = (globalStore.__tramFixes ??= new Map<string, TramFix>());

/** Publish this poll's tram positions. Replaces the previous set outright: a tram missing from the new
 *  feed has no current fix, and holding the old one would hand the sweep a measurement it has already
 *  used and would use again. */
export function putTramFixes(next: Map<string, TramFix>): void {
  fixes.clear();
  for (const [vehicleId, fix] of next) fixes.set(vehicleId, fix);
}

/** The latest reported position for a tram, or null. Keyed by fleet number as a string — what GTFS-R uses
 *  as a tram's vehicle id, and what the sweep keys its sightings by. */
export function getTramFix(vehicleId: string): TramFix | null {
  return fixes.get(vehicleId) ?? null;
}
