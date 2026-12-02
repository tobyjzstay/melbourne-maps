/**
 * What a status dot can say.
 *
 * The numbers are the wire format (/api/sync keys its route lists by them, see SyncSections.routes), so
 * new members go on the end. Ordered by how common each is so frequent buckets get short keys (a
 * measured night: 95 routes LIVE, 9 RUNNING, 0 UNSCHEDULED). Importance is `PRIORITY` below; never rank
 * statuses by their numeric value.
 */
export enum Status {
  LIVE,
  RUNNING,
  SCHEDULED,
  UNSCHEDULED,
}

// The one rule that turns evidence about a service into a status dot. Callers say what they know ("I
// have a GTFS-R position"), never what to show, so the lists, search and map can't disagree again.
//
// A TramTracker estimate counts as live as much as a GTFS-R position: over 1365 (tram, instant) pairs
// the estimate sat a median 125m from a GTFS-R fix taken at that instant, the GTFS-R marker 318m (the
// tram feed is never fresher than 76s). The map marks an estimate as a ghost instead.
//
// Status.RUNNING is a named vehicle with only a predicted position: the live colour without the pulse.
// A trip GTFS-R predicts with no vehicle reporting it has nothing to name, so it is SCHEDULED (see
// vehicleEvidence). Nothing running now (e.g. not started yet) gets no dot: statusOf returns null.

/**
 * What is known about one variant, route, departure or vehicle at this instant.
 *
 * Don't offer evidence the map would not draw: a tram at AtLayover is parked and its marker hidden, so it
 * must not be passed as `tracker` (trackerShapeIds in maps.tsx excludes them).
 */
export type StatusEvidence = {
  gtfsr?: boolean;
  /** No live vehicle, but the timetable puts a trip mid-run at this instant. */
  runningNow?: boolean;
  /** The live vehicle's trip is in the GTFS timetable. Meaningless without `gtfsr` or `tracker`. */
  scheduled?: boolean;
  /** TramTracker estimates put a vehicle here now, not at a layover. */
  tracker?: boolean;
  /** A named vehicle is running this, but its position is only predicted, with no sighting behind it.
   *  Between `gtfsr`/`tracker` and `runningNow` (timetable only, no vehicle). */
  unplaced?: boolean;
};

export function statusOf(evidence: StatusEvidence): Status | null {
  if (evidence.gtfsr || evidence.tracker)
    return evidence.scheduled ? Status.LIVE : Status.UNSCHEDULED;
  if (evidence.unplaced) return Status.RUNNING;
  if (evidence.runningNow) return Status.SCHEDULED;
  return null;
}

// Which status wins when a row stands for several things (a route row's variants, a stop row's
// departures). UNSCHEDULED outranks LIVE: an off-schedule service is rarer and worth surfacing. An
// explicit list because it deliberately disagrees with the enum's wire order.
const PRIORITY: readonly Status[] = [
  Status.UNSCHEDULED,
  Status.LIVE,
  Status.RUNNING,
  Status.SCHEDULED,
];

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
