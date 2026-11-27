import { processShared } from "@/app/lib/process-shared";
import type { TtNextPredictedRoute } from "@/types/tramtracker/next-predicted-routes-collection";

// Everything below is written in one half of the server and read in the other: the sweep (run by the
// poller started from instrumentation.ts) publishes boards and plans that the departures route reads,
// and the GTFS-R merge records the trips it overruled for the sweep to read back. Under Turbopack those
// halves load separate copies of this module, so the state is pinned per process (see processShared).
const NAMESPACE = "tram-boards:v1";

/** How long a stop's departure board counts as current, for BOTH readers of it.
 *
 *  The sweep and a rider's stop board ask TramTracker the identical question —
 *  GetNextPredictedRoutesCollection/{stopNo}/0/false — and used to ask it separately, so a swept stop
 *  could be fetched twice within the same half-minute by two subsystems that never compared notes. One
 *  window, one answer: the sweep's cache expires on it, the departures board's cache expires on it, and
 *  a board the sweep has already read is handed straight to the departures board rather than re-fetched.
 *
 *  30s is the sweep's cost floor — ~380 upstream calls per cycle — and a departure board is quoted to the
 *  minute, so a reading up to half a minute old still rounds to the same displayed time. */
/** The beat everything tram-live runs on: the sweep's cadence, how long a board reading counts as
 *  current, and the departures cache's window — one number so the three cannot disagree.
 *
 *  A MINUTE, not the half it used to be. The boards now come from the web controllers (see
 *  app/api/tramtracker/ashx), and those sit behind a firewall that blocks a client for bursting: across
 *  80,251 logged requests it let a median of 77 through before the first block, within a second or two,
 *  and refilled only a little for waiting longer. Halving the number of cycles halves the volume, and
 *  the board pass inside each one is now spread rather than fired at once (see BOARD_SPREAD_MS). A
 *  minute-old board costs little: TramTracker re-predicts about every 20-30s, and the positions drawn
 *  from it are re-interpolated every 15s regardless. */
export const BOARD_TTL_MS = 60 * 1000;

/** Boards the sweep read this cycle, keyed by TramTracker StopNo. Raw rows, NOT the sweep's per-tram
 *  sightings: the sweep keeps only the soonest sighting per tram and throws away the scheduled rows with
 *  no tram assigned (VehicleNo 0/-1), which is exactly what a rider's board needs to show. */
const boards = processShared(
  NAMESPACE,
  "boards",
  () => new Map<number, TtNextPredictedRoute[]>(),
);
/** When `boards` and `planCalls` were last published. */
const readings = processShared(NAMESPACE, "readings", () => ({
  boardsAt: 0,
  plansAt: 0,
}));

/** Publish a completed sweep's boards. Replaces the previous cycle outright — a stop missing from the new
 *  sweep is a stop we no longer have a current answer for, and holding the old one would be worse than
 *  fetching. */
export function putSweptBoards(
  next: Map<number, TtNextPredictedRoute[]>,
  at: number,
): void {
  boards.clear();
  for (const [stopNo, rows] of next) boards.set(stopNo, rows);
  readings.boardsAt = at;
}

/** This stop's board as the sweep last read it, or null when the sweep doesn't cover the stop or its
 *  reading has aged past BOARD_TTL_MS. Null means "fetch it yourself" — never a stale answer. */
export function getSweptBoard(stopNo: number): TtNextPredictedRoute[] | null {
  if (Date.now() - readings.boardsAt > BOARD_TTL_MS) return null;
  return boards.get(stopNo) ?? null;
}

/** One tram's predicted call at a stop, derived from the tram's own run rather than from that stop's
 *  board. Shaped like the fields a departure row needs, so the stop board can consume it directly. */
export type PlanCall = {
  airConditioned: boolean;
  destination: string;
  isLowFloor: boolean;
  /** ISO UTC. */
  predicted: string;
  /** Headboard number, which carries the variant suffix ("3a") the bare route drops. */
  routeNo: string;
  /** Where the time came from, because the two are not equally strong.
   *
   *  "run"      — TramTracker's own prediction for this stop, from the tram's current run. Same number
   *               the stop's board would show.
   *  "upcoming" — a run the tram has NOT started. TramTracker named the vehicle for it and predicted the
   *               ONE stop the sweep sighted it at; every other stop is the matched GTFS trip's schedule
   *               shifted onto that sighting. The vehicle attribution is observed, the intermediate
   *               times are projected. */
  source: "run" | "upcoming";
  /** The GTFS trip behind the call — the tram's assigned trip for a "run" call, the matched trip of the
   *  later service for an "upcoming" one. Null when the sweep couldn't place the run.
   *
   *  Carried because it answers two questions no time comparison can. Whether the call TERMINATES here
   *  (this stop is the trip's last), so the row belongs under Arrivals; and WHICH schedule row it is, so
   *  the two pair exactly instead of by proximity. */
  tripId: string | null;
  vehicleNo: number;
};

/** Every stop the tracked fleet expects to reach, and when — keyed by TramTracker StopNo.
 *
 *  This is the sweep's other half. The sweep reads 381 BOARDS, but it also holds a PLAN for each tram:
 *  that tram's whole remaining run, stop by stop, from TramTracker's per-tram endpoint. Inverted from
 *  "tram → its stops" to "stop → the trams due there", those plans answer the stop-board question for
 *  stops the sweep never polls.
 *
 *  Measured against the boards the sweep read at the same instant: the plans reach 1508 of 1658 stops
 *  (91%), 1169 of which are not in the sweep list at all, and their times agree with the real boards to
 *  p50 0s / p90 30s, 97% within a minute. Both numbers come from TramTracker, so agreement is expected —
 *  the plan is the same prediction seen from the tram's side.
 *
 *  It also goes DEEPER than a board can. A stop board is capped at 3 rows per route and, on the shared
 *  city corridors, usually returns one; the plans carry every tram heading for that stop regardless. On
 *  the same reading that was 1231 rows the boards did not list. */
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

/** Plans outlive boards, deliberately.
 *
 *  A board reading is a snapshot of "who is due here next" and goes off quickly. A plan is a list of
 *  ABSOLUTE arrival times for one tram's remaining run: an hour later it is still the same claim, just an
 *  un-corrected one, drifting only by however much the run has slipped since the last re-timing.
 *
 *  It also has to outlive the board window for the thing to work at all. A cycle is BOARD_TTL_MS of
 *  waiting plus the sweep itself, and in the morning peak that sweep takes ~20s — so plans expiring on
 *  the board's clock would go dark for the last third of every cycle and send those stops back to
 *  fetching. Three windows covers a slow cycle with room to spare. */
const PLAN_TTL_MS = 3 * BOARD_TTL_MS;

/** The trams due at this stop according to their own plans, soonest first. Past-due calls are dropped —
 *  a plan keeps a stop until the tram is observed beyond it, so without this a board would still be
 *  offering trams that left minutes ago. */
export function getPlanCalls(stopNo: number): PlanCall[] {
  if (Date.now() - readings.plansAt > PLAN_TTL_MS) return [];
  const now = Date.now();
  return (planCalls.get(stopNo) ?? []).filter(
    (call) => Date.parse(call.predicted) >= now - 60_000,
  );
}

/** Trams whose GTFS-R trip the sweep overruled, and when.
 *
 *  Recorded because the correction erases its own evidence: once applyTramMatches has rewritten the trip,
 *  the feed and the sweep agree and nothing downstream can tell that they ever didn't. But the fact
 *  matters beyond the trip id — a feed entry that had the tram on the wrong leg of its route is telling
 *  us its view of that tram is wrong, and its POSITION is part of that view. Measured, every
 *  discriminating disagreement was a direction inversion, so the reported position was on the wrong side
 *  of the route.
 *
 *  Written by the vehicle-positions merge, read by the sweep when it builds each sighting, so the client
 *  can decide what to draw. TTL'd rather than cleared per poll: a tram is corrected on the polls where
 *  the feed still disagrees, and a gap of one poll shouldn't flap the map. */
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
