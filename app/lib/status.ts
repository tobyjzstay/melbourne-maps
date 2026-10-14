/**
 * What a status dot can say.
 *
 * THE NUMBERS ARE THE WIRE FORMAT — /api/sync keys its route lists by them (see SyncSections.routes)
 * — so the order of these members is a contract, not a detail. Adding one goes on the end;
 * renumbering silently reassigns every route in a payload.
 *
 * Ordered by HOW COMMON each one is, so the buckets a payload almost always carries get the short
 * keys and the rare one is last: a measured night had 95 routes LIVE, 9 RUNNING and none at all
 * UNSCHEDULED, which only happens when a vehicle is running a route its timetable says is finished
 * for the day.
 *
 * NOT ordered by importance — that is `PRIORITY` below, which is an explicit list precisely because
 * the two disagree: UNSCHEDULED is the rarest on the wire and the FIRST thing worth surfacing when a
 * row stands for several services. Nothing may rank statuses by their numeric value.
 *
 * Lives here rather than beside the component that paints it because the rule below is what defines
 * them, and both the client and the server answer with them.
 */
export enum Status {
  LIVE,
  RUNNING,
  SCHEDULED,
  UNSCHEDULED,
}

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
// The ordering is the point, and the top two used to be split. A GTFS-R position is a vehicle reporting
// where it is; a TramTracker estimate is an arrival time a stop board predicted. That read as the weaker
// claim, so it got a hollow ring rather than a filled, pulsing dot.
//
// It is not the weaker claim. Measured over 1365 (tram, instant) pairs, scored against a GTFS-R fix
// timestamped at the instant in question: the TramTracker estimate sat a median 125m from it, and the
// GTFS-R marker 318m — because the tram feed delivers nothing fresher than 76s old (median 83s, so
// ~400m of travel at Melbourne's door-to-door average). Both are live information. What differs is where
// the POSITION comes from, and the map says that itself, by drawing an estimate as a ghost.
//
// So a dot is a claim about whether we know this service is running NOW, and both sources support it.
// Below them the timetable alone is grey: believed, not seen. And a service that has not started yet gets
// nothing, because a dot is a statement about now.
//
// Status.RUNNING is the one in between, and it is produced: a NAMED vehicle whose position came from a
// prediction with no sighting behind it. We know which vehicle is on the trip and cannot say where it
// is, which is more than the timetable alone and less than seeing it. It takes the live colour without
// the pulse — the colour is the claim "this is running", the movement the claim "this is where it is".
//
// A GHOST is not this, and the distinction is the whole of it: a trip GTFS-R predicts with NO vehicle
// reporting it has nothing to name, so it is a timetable claim however confident the stop predictions,
// and it gets SCHEDULED like any other. See vehicleEvidence. Live word that it is running, no sighting of
// where. It takes the live colour without the pulse, because the colour is the claim "this is running"
// and the movement is the claim "this is where it is".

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
  /** No live vehicle, but the timetable puts a trip mid-run at this instant. */
  runningNow?: boolean;
  /** That live vehicle is running a trip the GTFS timetable schedules. Meaningless without one of the
   *  two above; an unscheduled live vehicle is the case this separates. */
  scheduled?: boolean;
  /** TramTracker estimates put a vehicle here now, and it is not at a layover. */
  tracker?: boolean;
  /** A NAMED vehicle is running this and nothing can currently say where it is: its position was
   *  predicted and no sighting stands behind it. Weaker than the two above (nobody can see it) and
   *  stronger than `runningNow` (the timetable with no vehicle at all, which is what a ghost is), and
   *  that gap is what Status.RUNNING fills. */
  unplaced?: boolean;
};

/** The dot for this evidence, or null for no dot at all. */
export function statusOf(evidence: StatusEvidence): Status | null {
  // Either source counts as knowing where this service is now — see the note above on why the estimate
  // is not the weaker claim.
  if (evidence.gtfsr || evidence.tracker)
    return evidence.scheduled ? Status.LIVE : Status.UNSCHEDULED;
  // Known to be running, but unplaceable — see StatusEvidence.unplaced.
  if (evidence.unplaced) return Status.RUNNING;
  if (evidence.runningNow) return Status.SCHEDULED;
  return null;
}

// Which status wins when a row stands for several things — a route row for its variants, a stop row for
// its departures. UNSCHEDULED outranks LIVE deliberately: a route running an off-schedule service is
// worth surfacing at a glance, and it is rarer than a route simply running.
//
// AN EXPLICIT LIST, NOT THE ENUM'S NUMERIC ORDER. This ranks by importance and the enum numbers by how
// common each status is (they are the wire format — see Status), so the two are deliberately different
// and UNSCHEDULED sits at opposite ends of each. Ranking implicitly is what broke this before: the
// comment on Status claimed "LIVE=0 … INACTIVE=4" while UNSCHEDULED was actually 0, so the Math.min
// that aggregated a route's variants was ranking by an order nobody had checked.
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
