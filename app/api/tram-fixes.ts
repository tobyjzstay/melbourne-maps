/** Reported tram positions from GTFS-R, published by the vehicle-positions merge for the sweep to read.
 *  Published rather than imported because the merge already imports the sweep (same as tram-boards).
 *  A reported position is an independent measurement of run progress, so its difference from the sweep's
 *  interpolated estimate is drift that feeds back into the plan's clock (see applyPositionDrift). */
export type TramFix = {
  /** The fix's own timestamp, not when we received it. Fixes arrive late (median 27s, p90 106s), so
   *  compare estimates at this instant. */
  at: number;
  /** Degrees. Derived from displacement, not reported: the tram feed carries no heading (see
   *  deriveBearings). null when neither could supply one, never 0-as-unset. */
  bearing: number | null;
  lat: number;
  lon: number;
};

/** Pinned to globalThis: the background poller (instrumentation.ts) and the route handlers get separate
 *  copies of this module under Turbopack, so a module-level Map left the sweep reading an empty one
 *  (the correction fired 0 times a cycle instead of 85). */
const globalStore = globalThis as typeof globalThis & {
  __tramFixes?: Map<string, TramFix>;
};
const fixes = (globalStore.__tramFixes ??= new Map<string, TramFix>());

/** Replaces the previous set outright: a tram missing from the new feed has no current fix, and keeping
 *  the old one would feed the sweep a measurement it has already used. */
export function putTramFixes(next: Map<string, TramFix>): void {
  fixes.clear();
  for (const [vehicleId, fix] of next) fixes.set(vehicleId, fix);
}

/** Keyed by fleet number as a string, which is GTFS-R's tram vehicle id. */
export function getTramFix(vehicleId: string): TramFix | null {
  return fixes.get(vehicleId) ?? null;
}
