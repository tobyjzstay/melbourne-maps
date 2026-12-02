import { processShared } from "@/app/lib/process-shared";
import type { TtNextPredictedRoute } from "@/types/tramtracker/next-predicted-routes-collection";

// Each piece of state here is written in one half of the server and read in the other, which Turbopack
// loads as separate module copies — hence processShared.
const NAMESPACE = "tram-boards:v1";

/** The beat for everything tram-live: the sweep's cadence, a board reading's lifetime and the departures
 *  cache. A minute rather than 30 s, because the web controllers' firewall blocks bursts (a median of 77
 *  requests before cutting in) and TramTracker only re-predicts every 20-30 s anyway. */
export const BOARD_TTL_MS = 60 * 1000;

/** Raw board rows by StopNo, including the unassigned ones (VehicleNo 0/-1) the sweep's sightings
 *  drop. */
const boards = processShared(
  NAMESPACE,
  "boards",
  () => new Map<number, TtNextPredictedRoute[]>(),
);
const readings = processShared(NAMESPACE, "readings", () => ({
  boardsAt: 0,
  plansAt: 0,
}));

/** Replaces outright: a stop the new sweep missed should be fetched, not served stale. */
export function putSweptBoards(
  next: Map<number, TtNextPredictedRoute[]>,
  at: number,
): void {
  boards.clear();
  for (const [stopNo, rows] of next) boards.set(stopNo, rows);
  readings.boardsAt = at;
}

export function getSweptBoard(stopNo: number): TtNextPredictedRoute[] | null {
  if (Date.now() - readings.boardsAt > BOARD_TTL_MS) return null;
  return boards.get(stopNo) ?? null;
}

/** A tram's predicted call at a stop, from the tram's own run rather than the stop's board. */
export type PlanCall = {
  airConditioned: boolean;
  destination: string;
  isLowFloor: boolean;
  /** ISO UTC. */
  predicted: string;
  /** Headboard number, which carries the variant suffix ("3a") the bare route drops. */
  routeNo: string;
  /** "run": TramTracker's own prediction for this stop. "upcoming": a run the tram hasn't started —
   *  only the sighted stop is predicted, the rest is the matched trip's schedule shifted onto that
   *  sighting. */
  source: "run" | "upcoming";
  /** The assigned trip ("run") or the later service's matched trip ("upcoming"); null when unplaced. It
   *  says whether the call terminates here, and which schedule row it pairs with exactly. */
  tripId: string | null;
  vehicleNo: number;
};

/** The fleet's plans inverted to stop → trams due there, by StopNo. They reach 91% of stops (the sweep
 *  polls 23%), agree with the real boards to p90 30 s, and aren't capped at 3 rows per route. */
const planCalls = processShared(
  NAMESPACE,
  "planCalls",
  () => new Map<number, PlanCall[]>(),
);

export function putPlanCalls(next: Map<number, PlanCall[]>, at: number): void {
  planCalls.clear();
  for (const [stopNo, calls] of next) planCalls.set(stopNo, calls);
  readings.plansAt = at;
}

/** Plans outlive boards: their times are absolute and stay valid, and expiring on the board's clock
 *  left stops dark for the tail of every slow cycle. */
const PLAN_TTL_MS = 3 * BOARD_TTL_MS;

/** Drops past-due calls: a plan keeps a stop until the tram is seen beyond it. */
export function getPlanCalls(stopNo: number): PlanCall[] {
  if (Date.now() - readings.plansAt > PLAN_TTL_MS) return [];
  const now = Date.now();
  return (planCalls.get(stopNo) ?? []).filter(
    (call) => Date.parse(call.predicted) >= now - 60_000,
  );
}

/** Trams whose GTFS-R trip the sweep overruled, and when. Recorded because the correction erases the
 *  disagreement, and a feed that had the tram on the wrong leg has its position wrong too. TTL'd, so a
 *  single agreeing poll doesn't flap the map. */
const replacedTrips = processShared(
  NAMESPACE,
  "replacedTrips",
  () => new Map<string, number>(),
);
const REPLACED_TTL_MS = 2 * 60_000;

export function noteTripReplaced(fleetNumber: string): void {
  replacedTrips.set(fleetNumber, Date.now());
  if (replacedTrips.size > 5000) replacedTrips.clear();
}

export function tripWasReplaced(fleetNumber: string): boolean {
  const at = replacedTrips.get(fleetNumber);
  return at != null && Date.now() - at < REPLACED_TTL_MS;
}
