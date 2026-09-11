import { Status } from "../components/StatusDot";

// The one rule that turns what we know about a service into a status dot.
//
// There were four of these, and they disagreed. The filter panel asked whether any of a variant's shapes
// was in liveShapeIds; the search's vehicle rows re-derived the same idea from ShapeMeta and a pattern
// schedule; the departures board asked whether a vehicle id was in vehicleMap and not approximate; and
// the map markers had no notion of status at all, deciding visibility through twelve unrelated gates. The
// same tram could therefore be green in one list, grey in another and absent from the map.
//
// So every caller now answers the same four questions and this decides. The questions are about EVIDENCE,
// not about presentation, which is what stops the rule drifting again: a caller cannot express "show it
// green", only "I have a GTFS-R position for it".
//
// The ordering is the point. A GTFS-R position is a vehicle reporting where it is. A TramTracker estimate
// is an arrival time a stop board predicted, which places a vehicle on a route but not on the map with
// the same confidence — so it reads as a hollow ring rather than a filled, pulsing dot. Below both,
// the timetable alone is grey: believed, not seen. And a service that has not started yet gets nothing,
// because a dot is a statement about now.

/**
 * What is actually known about one thing — a variant, a route, a departure, a vehicle — at this instant.
 *
 * Callers are responsible for not offering evidence the map would not draw. In particular a tram
 * TramTracker reports as AtLayover is parked between runs and its marker is hidden, so it must not be
 * passed as `tracker` — see trackerShapeIds in maps.tsx, which excludes them at the source.
 */
export type StatusEvidence = {
  /** A GTFS-R vehicle position puts a vehicle here now. */
  gtfsr?: boolean;
  /** TramTracker estimates put a vehicle here now, and it is not at a layover. */
  tracker?: boolean;
  /** That live vehicle is running a trip the GTFS timetable schedules. Meaningless without one of the
   *  two above; an unscheduled live vehicle is the case this separates. */
  scheduled?: boolean;
  /** No live vehicle, but the timetable puts a trip mid-run at this instant. */
  runningNow?: boolean;
};

/** The dot for this evidence, or null for no dot at all. */
export function statusOf(evidence: StatusEvidence): Status | null {
  if (evidence.gtfsr)
    return evidence.scheduled ? Status.LIVE : Status.UNSCHEDULED;
  if (evidence.tracker)
    return evidence.scheduled ? Status.RUNNING : Status.UNSCHEDULED;
  if (evidence.runningNow) return Status.SCHEDULED;
  return null;
}

// Which status wins when a row stands for several things — a route row for its variants, a stop row for
// its departures. UNSCHEDULED outranks LIVE deliberately: a route running an off-schedule service is
// worth surfacing at a glance, and it is rarer than a route simply running.
//
// An explicit list rather than the enum's numeric order, which used to carry this implicitly and got it
// wrong: the comment on Status claimed "LIVE=0 … INACTIVE=4" while UNSCHEDULED was actually 0, so the
// Math.min that aggregated a route's variants was ranking by an order nobody had checked.
const PRIORITY: readonly Status[] = [
  Status.UNSCHEDULED,
  Status.LIVE,
  Status.RUNNING,
  Status.SCHEDULED,
];

/** The highest-priority status among several, or null when none of them has one. */
export function bestStatus(statuses: Iterable<Status | null>): Status | null {
  let best: Status | null = null;
  let bestRank = PRIORITY.length;
  for (const status of statuses) {
    if (status == null) continue;
    const rank = PRIORITY.indexOf(status);
    if (rank >= 0 && rank < bestRank) {
      bestRank = rank;
      best = status;
    }
  }
  return best;
}
