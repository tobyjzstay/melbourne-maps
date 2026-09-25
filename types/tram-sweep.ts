// The live tram picture produced by the stop-board sweep (app/api/tram-sweep.ts), shared by the server
// that builds it and the client that renders it. Ours, not TramTracker's — the wire types those are
// derived from live in types/tramtracker.

/** A service a tram is scheduled to run, as seen on a stop board. */
export type TramService = {
  /** When it was sighted — the first board sighting of that run, so roughly its start. */
  at: string;
  destination: string;
  directionId: number | null;
  /** The headboard number, which carries the variant suffix the bare route drops. */
  headBoardRouteNo: string;
  /** The bare route ("59"), suffix and all dropped. */
  routeNo: string;
  serviceDate: string | null;
  shapeId: string | null;
  /** Where it was sighted: the stop whose board named this run. */
  stopName: string;
  stopNo: number;
  /** The GTFS trip behind it, matched from the stop + time (see matchTramServiceTrip). Null when nothing
   *  scheduled fits, which leaves the row informational rather than selectable — better than pointing it
   *  at a trip we guessed. */
  tripId: string | null;
};

/** One tram, as the sweep saw it. */
export type TramSighting = {
  airConditioned: boolean;
  /** The tram is parked at a layover: TramTracker's own `AtLayover`, taken from the per-tram response the
   *  sweep already fetches for the plan. It does NOT mean the tram has no predictions — 8 of 9 flagged
   *  trams in a live sample had a full plan. It means the tram is sitting at the ORIGIN of the run that
   *  plan describes, waiting to start it, which is why the boards name it at all.
   *
   *  ~8% of the fleet at any moment, and every one of them clustered on a terminus. The map hides them
   *  unless selected: a tram that isn't going anywhere is clutter, not information.
   *
   *  Goes false as soon as the plan puts a stop behind the tram (see TramTrack.atLayover). */
  atLayover: boolean;
  /** The tram has not STARTED its run: nothing TramTracker knows about it is behind it, and its first
   *  call is still minutes away (see awaitingRunStart). The sibling of `atLayover` — TramTracker's flag
   *  covers the trams it calls parked, this covers the ones that are just as stationary without it — and
   *  the map hides both the same way, so a tram that will not move for a quarter of an hour is not drawn
   *  as though it were running.
   *
   *  Recomputed with the positions rather than fixed at sweep time, since it is a statement about now:
   *  a tram waiting at 20:01 for a 20:14 departure starts running without the boards being re-read. */
  awaitingRun: boolean;
  /** Direction of travel in degrees, derived from the route's own stop order: the bearing of the segment
   *  the tram is currently on (previous stop → next stop). TramTracker reports no bearing, and a tram
   *  from the sweep has no trip and so no shape for the map to infer one from — but the ordered stop
   *  coordinates are enough. Null when the direction is unknown (a stop serving both ways) or the stop
   *  has no neighbour to take a bearing from. */
  bearing: number | null;
  destination: string;
  /** A trusted reported position has put this tram's ESTIMATE more than DRIFT_MAX_METRES from where we
   *  drew it, on two consecutive comparisons — see nextDispute. The map then prefers the reported
   *  position for this tram: the estimate is the better marker in general, but not when an observation
   *  that has passed every test we have keeps saying it is two stops wrong. Absent means undisputed. */
  disputed?: boolean;
  /** TramTracker's predicted arrival for THIS tram at each stop of its current run, bridged to GTFS stop
   *  ids, ACCUMULATED over the life of the run.
   *
   *  Two sources, merged: the tram's captured plan, and the stop boards that named it. A board reading
   *  wins on a stop both describe, being the fresher word on it.
   *
   *  Accumulated because both sources are forward-looking — the per-tram endpoint returns only the stops
   *  still ahead, and a board only names a tram until it has been. A stop is added when first predicted,
   *  updated while TramTracker keeps speaking about it, and then LEFT as it was once it falls out of the
   *  feed, so the last thing TramTracker said about a stop survives the tram passing it. The list is
   *  dropped whole when the tram starts a different run.
   *
   *  Still not a stopping pattern: it holds the stops TramTracker happened to mention, which is most of a
   *  run but not a guarantee of one. Never use it to decide which stops the tram serves. */
  estimates: { estimated: string; stopId: string }[];
  /** True when the GTFS-R feed named a DIFFERENT trip for this tram and the sweep's was used instead.
   *
   *  Every disagreement the stopping pattern could judge was the feed placing the tram on the opposite
   *  leg of its route, so an entry that got this wrong is not to be trusted about where the tram is
   *  either — the map draws the estimate instead, and keeps the reported position for the selected
   *  vehicle only, where the two can be compared. */
  feedTripReplaced: boolean;
  /** The GTFS-R position for this tram passed every test the sweep has for it THIS CYCLE: present,
   *  fresher than staleSeconds, heading with us rather than against us (which is what condemns route
   *  30's reverse-tagged entries), on our own line rather than a street beside it, and with a position of
   *  ours published at its own instant to compare against — and it then agreed with us to within
   *  DRIFT_MAX_METRES. In other words, a reported position worth believing about this tram.
   *
   *  Absent means only that: not corroborated this cycle. The map reads it to decide whether to draw the
   *  estimate solid (see observedIds) — an estimate with a trustworthy fix behind it is an observed tram,
   *  one without is a prediction and says so. See measureResidual, which is the test. */
  fixTrusted?: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  /** The headboard number, which carries the variant suffix ("3a") the bare route drops. */
  headBoardRouteNo: string;
  /** The tram's estimated position: interpolated along the leg from the stop it last called at to the one
   *  it's heading for, by how much of the remaining journey time has elapsed (see app/lib/tram-progress).
   *  Falls back to the next stop itself when there's no previous stop to measure from. */
  lat: number | null;
  lon: number | null;
  lowFloor: boolean;
  nextStopName: string;
  /** The soonest stop this tram is predicted at — the closest thing to a position the service offers.
   *  Combined with the route's stop order it places the tram between this stop and the previous; `predicted`
   *  is when it is due there. */
  nextStopNo: number;
  /** Whether TramTracker publishes a per-tram PLAN for this tram — the endpoint that returns every stop
   *  left in its run. False leaves `estimates` board-derived: the stops that happened to name it, which is
   *  a SAMPLE of the run and not a description of it.
   *
   *  The distinction decides whether those stops may shape the pattern or only time it. Two things a
   *  sample can never show. Its last entry is not the end of the run — TramTracker's boards are DEPARTURE
   *  boards, and a terminating stop record has none, so no board can ever name a run's final stop
   *  (Waterfront City #D11 is GTFS 46874 / StopNo 8008 and returns an empty board, while its origin twin
   *  18038 returns rows). And a gap in it is not a stop being skipped, only one no board has mentioned
   *  yet — City Circle trams starting a lap are known three stops ahead, not twenty-seven.
   *
   *  Measured live: all 5 trams whose estimates lacked their pattern's final stop were board-only, and no
   *  tram with a plan was missing it — for those the terminus anchor in matchTramTrip makes it structural.
   *  So the trams this flag marks are exactly the ones whose stops must not be read as a pattern. */
  planKnown: boolean;
  /** When the tram is due at `nextStopNo`. */
  predicted: string | null;
  prevStopName: string;
  /** The leg the estimate sits on, and how far along it (0-1). `prevStopNo` is null before the tram has
   *  been seen leaving a stop, where the position is the next stop exactly. */
  prevStopNo: number | null;
  progress: number;
  /** The GTFS route_id for `routeNo`, resolved server-side. Null when the number has no GTFS route —
   *  without it the map can't attribute the tram to a route and won't draw it. */
  routeId: string | null;
  /** The bare route ("70"). */
  routeNo: string;
  /** True when the accumulated estimates begin at the START of this run — i.e. the sweep watched the tram
   *  change runs rather than finding it mid-journey. Only then can the stop-pattern match anchor where the
   *  run began, which is what tells a truncated working from the full-length pattern that contains it
   *  (see matchTramTrip's `startsAt`). */
  runStartKnown: boolean;
  /** The line to DRAW, assigned with `tripId` and null on the same terms — but not always the trip's own
   *  pattern. The two are scored separately: the trip answers "which service is this", where stops
   *  nobody watched carry no evidence, and the shape answers "where does it go", where they carry all of
   *  it. A tram on route 58's Peel St works pattern is drawn on that pattern and timed off a
   *  full-length trip that runs today (see `drawn` in matchTramTrip). The stop timeline follows this
   *  field rather than the trip where they differ — see `patternShapeId` in the info panel. */
  shapeId: string | null;
  /** How many sweep stops saw it. 1 means a single sighting, so treat the direction as weaker evidence. */
  sightings: number;
  /** The special-event notice text behind `hasSpecialEvent`, when TramTracker gives one.
   *
   *  Carried because the panel PRINTS it, and the panel is now served from this sighting rather than
   *  from a per-tram call of its own — see app/api/tramtracker/run. A flag with no text would have made
   *  the banner appear empty. */
  specialEventMessage: string | null;
  /** The GTFS trip this tram is running. Assigned centrally across the whole fleet so no two trams claim
   *  the same trip — see assignTramTrips. Null when the tram's stops match nothing confidently, or when
   *  another tram was a better fit for every trip it could have had. */
  tripId: string | null;
  /** How `tripId` was arrived at, for the debug panel — this is a MATCH, not something either feed
   *  states, so its strength is otherwise invisible. Null when the tram has no trip. */
  tripMatch: {
    /** How many trips of the matched pattern were in the running at all. */
    candidates: number | null;
    /** How far the chosen trip's schedule sits from the tram's own prediction at the reference stop. */
    deltaMs: number;
    /** The gap between its best and second-best candidate. A large margin means the choice was clear-cut;
     *  near zero means two trips fitted almost equally and the winner was near-arbitrary. Null when there
     *  was only one candidate. */
    marginMs: number | null;
    /** Stops of the tram's own TramTracker plan the pattern had to contain, in order — the evidence. */
    planStops: number | null;
    /** Which of this tram's OWN ranked candidates it ended up with. 1 = its first choice; anything higher
     *  means another tram took that trip first, so the fleet-wide settlement moved it down. */
    rank: number | null;
    /** How well the tram's own stops fitted the pattern that won: +1 for each of the pattern's stops
     *  TramTracker named, −1 for each it didn't — split at the stop the tram is heading for, because the
     *  two halves are different qualities of evidence (see matchTramTrip).
     *
     *  `scoreAhead` covers the stops still in front of the tram, where TramTracker's list is complete, so
     *  a negative score there disqualifies the pattern outright and is never seen here. `scoreBehind`
     *  covers the stops it has passed and goes negative for a run we didn't watch from its start, which
     *  is why it only ranks. `score` is their sum and may be negative.
     *
     *  All three are null for a `stop + time` match, which scores no patterns at all. When every pattern
     *  was disqualified there is no score and `shapeId` is null: the line drawn for the tram is then the
     *  GTFS trip's, or the route's main pattern. */
    score: number | null;
    scoreAhead: number | null;
    scoreBehind: number | null;
    /** Which index the pattern came from: today's timetable, or the whole catalogue (a real variant that
     *  isn't scheduled today, so its trip's times come from an expired service day). */
    tier: "today" | "catalogue" | null;
    /** Which method found it. `stop pattern` compares the tram's whole TramTracker plan against the
     *  route's variants — strong. `stop + time` has only the stop it's heading for and the minute it's due
     *  there, used when TramTracker publishes no plan for the tram at all (the City Circle, whose per-tram
     *  endpoint returns nothing) — weaker, and the fields below are mostly null for it. */
    via: "stop pattern" | "stop + time";
  } | null;
  /** The GTFS service day (YYYYMMDD) `tripId`'s times anchor to — today's, or yesterday's for a run in
   *  the ≥24:00 tail. Null when there is no trip, or when the trip is the representative-pattern
   *  fallback whose times aren't this run's.
   *
   *  Carried because a trip id alone does not say WHICH running of it this is, and the surfaces that
   *  print a timetable need one. The info panel had been taking it from the GTFS-R entry's `startDate`,
   *  which 58% of trams don't have and a replay of a past instant almost never does — tram 6015 at
   *  20:01 on 11 Sep matched its trip to 12 seconds and still showed every row untimed, because nothing
   *  on the map could say which day that trip belonged to. The matcher knew all along: it resolved the
   *  candidate through that very service-day frame. */
  tripServiceDate: string | null;
  /** Direction, inferred from the sweep stop that saw it — the board itself doesn't report one. Null if
   *  the stop serves both directions (CBD/Docklands loops), where the sighting can't settle it. */
  up: boolean | null;
  /** Runs this tram is scheduled to make AFTER its current one, in order.
   *
   *  TramTracker publishes no roster, but a scheduled departure on a stop board carries a VehicleNo — so a
   *  board names a tram for a run it hasn't started yet. The sweep sees each tram at many stops and used to
   *  keep only the soonest; the rest are its later runs. Live, 96 of 164 trams had a next run already
   *  visible this way, including ones that change route (a 72 becoming a 16 forty minutes later). */
  upcoming: TramService[];
  vehicleNo: number;
};

/** A tram the boards named EARLIER in the session but not in this sweep: its last known identity, with
 *  no position. Kept so every surface can go on showing what TramTracker last said about a tram rather
 *  than falling back to a variant guessed off its GTFS shape — and so they all show the SAME thing.
 *  Overwritten whenever the boards name the tram again; never expired. */
export type RememberedTram = {
  destination: string;
  headBoardRouteNo: string;
  routeId: string | null;
  routeNo: string;
  /** When the boards last showed this — the age of the claim, for a caller that wants to weigh it. */
  sightedAt: string;
  vehicleNo: number;
};

/** A tram TramTracker NAMES but will not place: it states a route for the vehicle and then describes no
 *  usable run. Two ways that happens, and both are common enough to matter:
 *
 *   · an EMPTY run — `RouteNo` set, `Available: true`, and zero stops. Every City Circle tram is one
 *     (TramTracker never describes their runs), and so was G-class 7006 on route 59 while the search row
 *     beside it read N/A.
 *   · a STALE run — times that have already passed or are a shift away, rejected by runIsStale.
 *
 *  Identity only. There is nothing current to place, so this is never a TramSighting: no marker, no leg,
 *  no timeline (see the trams that were drawn frozen at a stop they had left hours before). It exists so
 *  a surface asked "what is tram 7006?" can answer "route 59" instead of N/A, and so that answer is the
 *  SAME one the fleet panel gives — which reaches it through its own per-tram call and would otherwise be
 *  the only surface that knows.
 *
 *  Absent for a tram TramTracker says nothing about at all: no routeNo means no claim to record, and that
 *  case stays N/A everywhere (tram 6003). */
export type UnplacedTram = {
  /** The last stop time of a STALE run — how out of date the claim is. Null for an empty run, which
   *  carries no times at all. */
  endedAt: string | null;
  headBoardRouteNo: string;
  routeId: string | null;
  routeNo: string;
  /** When TramTracker last actually made this claim. A claim is dropped as soon as a successful call
   *  stops making it, so ordinarily this is the current cycle — but a call that FAILS leaves the claim
   *  standing (not being able to ask is not an answer), and this is what bounds how long that can go on.
   *  It is also the only age an empty run has, `endedAt` being null for those. */
  seenAt: string;
  up: boolean | null;
  vehicleNo: number;
};

export type TramSweep = {
  durationMs: number;
  /** When the positions were last re-interpolated. Moves on every GTFS-R poll, unlike `sweptAt`, which
   *  stays at the last board read — the observation these positions are extrapolated from. */
  positionsAt?: string;
  remembered: RememberedTram[];
  /** Boards that errored. Non-zero means this sweep saw less than it should have. */
  stopsFailed: number;
  /** Sweep cost + freshness, so a caller can tell a fresh sweep from a cached one. */
  stopsPolled: number;
  sweptAt: string;
  trams: TramSighting[];
  /** Trams TramTracker names but won't place — identity, never placement. See UnplacedTram. */
  unplaced: UnplacedTram[];
};
