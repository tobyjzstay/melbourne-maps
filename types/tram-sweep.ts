// The live tram picture produced by the stop-board sweep (app/api/tram-sweep.ts), shared by server and
// client. Ours, not TramTracker's; the wire types live in types/tramtracker.

/** A service a tram is scheduled to run, as seen on a stop board. */
export type TramService = {
  /** The first board sighting of that run, so roughly its start. */
  at: string;
  destination: string;
  directionId: number | null;
  /** Carries the variant suffix the bare route drops. */
  headBoardRouteNo: string;
  /** The bare route ("59"). */
  routeNo: string;
  serviceDate: string | null;
  shapeId: string | null;
  /** The stop whose board named this run. */
  stopName: string;
  stopNo: number;
  /** Matched from the stop + time (matchTramServiceTrip). Null when nothing scheduled fits, leaving the row
   *  informational rather than pointing it at a guessed trip. */
  tripId: string | null;
};

export type TramSighting = {
  airConditioned: boolean;
  /** TramTracker's own `AtLayover`: the tram is at the origin of its plan's run, waiting to start (8 of 9
   *  flagged trams in a live sample had a full plan). ~8% of the fleet, all at termini; the map hides them
   *  unless selected. Goes false once the plan puts a stop behind the tram (TramTrack.atLayover). */
  atLayover: boolean;
  /** Nothing TramTracker knows about the tram is behind it and its first call is still minutes away
   *  (awaitingRunStart): the stationary trams TramTracker doesn't flag `atLayover`, hidden the same way.
   *  Recomputed with the positions: a tram waiting at 20:01 for 20:14 starts without a board re-read. */
  awaitingRun: boolean;
  /** Degrees, the bearing of the previous stop → next stop segment, since TramTracker reports none and a
   *  sweep tram has no shape to infer one from. Null when the direction is unknown (a stop serving both
   *  ways) or the stop has no neighbour. */
  bearing: number | null;
  destination: string;
  /** A trusted reported position put the estimate more than DRIFT_MAX_METRES off on two consecutive
   *  comparisons (nextDispute), so the map prefers the reported position. Absent means undisputed. */
  disputed?: boolean;
  /** TramTracker's predicted arrival for this tram at each stop of its current run, bridged to GTFS stop ids
   *  and accumulated over the run from its plan and the boards naming it (a board wins on a shared stop).
   *  Both sources only look forward, so a stop keeps the last thing said about it after the tram passes;
   *  dropped whole on a new run. Not a stopping pattern: never use it to decide which stops are served. */
  estimates: { estimated: string; stopId: string }[];
  /** GTFS-R named a different trip for this tram and the sweep's was used. Every such disagreement judged
   *  was the feed placing it on the opposite leg, so the map draws the estimate and keeps the reported
   *  position for the selected vehicle only. */
  feedTripReplaced: boolean;
  /** The GTFS-R position passed every test this cycle (fresh, heading with us, on our line, comparable at
   *  its own instant) and agreed within DRIFT_MAX_METRES: see measureResidual. The map draws a corroborated
   *  estimate solid (observedIds). Absent means only not corroborated this cycle. */
  fixTrusted?: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  /** Carries the variant suffix ("3a") the bare route drops. */
  headBoardRouteNo: string;
  /** Interpolated along the leg from the last stop to the next by elapsed journey time
   *  (app/lib/tram-progress); the next stop itself when there's no previous stop. */
  lat: number | null;
  lon: number | null;
  lowFloor: boolean;
  nextStopName: string;
  /** The soonest stop this tram is predicted at. With the route's stop order it places the tram between this
   *  stop and the previous; `predicted` is when it is due. */
  nextStopNo: number;
  /** TramTracker publishes a per-tram plan (every stop left in the run). False leaves `estimates`
   *  board-derived, a sample that may time the pattern but not shape it: boards are departure boards, so
   *  none names a run's final stop (Waterfront City #D11, StopNo 8008, returns an empty board), and a gap is
   *  only a stop no board has mentioned yet. Live, all 5 trams missing their final stop were board-only. */
  planKnown: boolean;
  /** When the tram is due at `nextStopNo`. */
  predicted: string | null;
  prevStopName: string;
  /** The leg the estimate sits on, and how far along it (0-1). `prevStopNo` is null before the tram has been
   *  seen leaving a stop, where the position is the next stop exactly. */
  prevStopNo: number | null;
  progress: number;
  /** Null when `routeNo` has no GTFS route, and the map then won't draw the tram. */
  routeId: string | null;
  /** The bare route ("70"). */
  routeNo: string;
  /** The accumulated estimates begin at the start of this run (the sweep saw it change runs), so the
   *  pattern match can anchor where the run began and tell a truncated working from its full pattern. */
  runStartKnown: boolean;
  /** The line to draw, null on the same terms as `tripId` but scored separately: the shape answers "where
   *  does it go", the trip "which service". A tram on route 58's Peel St works pattern is drawn on it and
   *  timed off a full-length trip (`drawn` in matchTramTrip). The stop timeline follows this field. */
  shapeId: string | null;
  /** How many sweep stops saw it. 1 means a single sighting, so the direction is weaker evidence. */
  sightings: number;
  /** The notice text behind `hasSpecialEvent`, which the panel prints (app/api/tramtracker/run serves it
   *  from this sighting). */
  specialEventMessage: string | null;
  /** Assigned fleet-wide so no two trams claim one trip (assignTramTrips). Null when the stops match nothing
   *  confidently, or another tram was a better fit for every trip it could have had. */
  tripId: string | null;
  /** How `tripId` was matched, for the debug panel (neither feed states it). Null with no trip. */
  tripMatch: {
    /** How many trips of the matched pattern were in the running at all. */
    candidates: number | null;
    /** The chosen trip's schedule against the tram's own prediction at the reference stop. */
    deltaMs: number;
    /** The gap between the best and second-best candidate; near zero means the winner was near-arbitrary.
     *  Null when there was one candidate. */
    marginMs: number | null;
    /** Stops of the tram's own plan the pattern had to contain, in order. */
    planStops: number | null;
    /** Which of this tram's own ranked candidates it got. Above 1: another tram took a better one first. */
    rank: number | null;
    /** +1 for each of the winning pattern's stops TramTracker named, −1 for each it didn't, split at the
     *  stop the tram is heading for (see matchTramTrip). A negative `scoreAhead` disqualifies a pattern, so
     *  it's never seen here; `scoreBehind` goes negative for a run not watched from its start, so it only
     *  ranks. `score` is their sum. All null for a `stop + time` match, or when every pattern failed. */
    score: number | null;
    scoreAhead: number | null;
    scoreBehind: number | null;
    /** Today's timetable, or the whole catalogue (a variant not scheduled today, expired service day). */
    tier: "today" | "catalogue" | null;
    /** `stop pattern` compares the tram's whole plan against the route's variants (strong). `stop + time`
     *  has only the next stop and its due minute, for trams with no plan (the City Circle). */
    via: "stop pattern" | "stop + time";
  } | null;
  /** YYYYMMDD service day `tripId`'s times anchor to: today's, or yesterday's for a ≥24:00 run. Null with no
   *  trip, or for the representative-pattern fallback. A trip id doesn't say which running this is, and the
   *  GTFS-R `startDate` is missing for 58% of trams and almost always in a replay. */
  tripServiceDate: string | null;
  /** From the sweep stop that saw it. Null where it serves both directions (CBD/Docklands loops). */
  up: boolean | null;
  /** Runs this tram is scheduled to make after its current one, in order, from boards naming its VehicleNo
   *  on a run not yet started (TramTracker publishes no roster). Live, 96 of 164 trams had one visible. */
  upcoming: TramService[];
  vehicleNo: number;
};

/** A tram the boards named earlier in the session but not this sweep: its last identity, no position, so
 *  every surface shows what TramTracker last said rather than a variant guessed off the GTFS shape.
 *  Overwritten whenever the boards name it again; never expired. */
export type RememberedTram = {
  destination: string;
  headBoardRouteNo: string;
  routeId: string | null;
  routeNo: string;
  /** When the boards last showed this: the age of the claim. */
  sightedAt: string;
  vehicleNo: number;
};

/** A tram TramTracker names but won't place: a route, then no usable run. Either empty (`RouteNo` set, zero
 *  stops: every City Circle tram) or stale (rejected by runIsStale). Identity only, never a TramSighting, so
 *  "what is tram 7006?" answers "route 59" instead of N/A, the same as the fleet panel. Absent for a tram
 *  with no routeNo at all (tram 6003). */
export type UnplacedTram = {
  /** The last stop time of a stale run. Null for an empty run, which carries no times. */
  endedAt: string | null;
  headBoardRouteNo: string;
  routeId: string | null;
  routeNo: string;
  /** When TramTracker last made this claim. A successful call that stops making it drops it, but a failed
   *  call leaves it standing, and this bounds how long. The only age an empty run has. */
  seenAt: string;
  up: boolean | null;
  vehicleNo: number;
};

export type TramSweep = {
  durationMs: number;
  /** When the positions were last re-interpolated: every GTFS-R poll, unlike `sweptAt` (the last board read
   *  they are extrapolated from). */
  positionsAt?: string;
  remembered: RememberedTram[];
  /** Boards that errored. Non-zero means this sweep saw less than it should have. */
  stopsFailed: number;
  stopsPolled: number;
  sweptAt: string;
  trams: TramSighting[];
  /** See UnplacedTram. */
  unplaced: UnplacedTram[];
};
