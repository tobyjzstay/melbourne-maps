// The live tram picture produced by the stop-board sweep (app/api/tram-sweep.ts), shared by the server
// that builds it and the client that renders it. Ours, not TramTracker's — the wire types those are
// derived from live in types/tramtracker.

/** A service a tram is scheduled to run, as seen on a stop board. */
export type TramService = {
  /** Bare route and the headboard number, which carries the variant suffix. */
  routeNo: string;
  headBoardRouteNo: string;
  destination: string;
  /** Where and when it was sighted — the first board sighting of that run, so roughly its start. */
  stopNo: number;
  stopName: string;
  at: string;
  /** The GTFS trip behind it, matched from the stop + time (see matchTramServiceTrip). Null when nothing
   *  scheduled fits, which leaves the row informational rather than selectable — better than pointing it
   *  at a trip we guessed. */
  tripId: string | null;
  shapeId: string | null;
  directionId: number | null;
  serviceDate: string | null;
};

/** One tram, as the sweep saw it. */
export type TramSighting = {
  vehicleNo: number;
  /** The bare route ("70"). */
  routeNo: string;
  /** The headboard number, which carries the variant suffix ("3a") the bare route drops. */
  headBoardRouteNo: string;
  destination: string;
  /** Direction, inferred from the sweep stop that saw it — the board itself doesn't report one. Null if
   *  the stop serves both directions (CBD/Docklands loops), where the sighting can't settle it. */
  up: boolean | null;
  lowFloor: boolean;
  airConditioned: boolean;
  hasDisruption: boolean;
  hasSpecialEvent: boolean;
  /** The soonest stop this tram is predicted at, and when — the closest thing to a position the service
   *  offers. Combined with the route's stop order it places the tram between this stop and the previous. */
  nextStopNo: number;
  nextStopName: string;
  predicted: string | null;
  /** The tram's estimated position: interpolated along the leg from the stop it last called at to the one
   *  it's heading for, by how much of the remaining journey time has elapsed (see app/lib/tram-progress).
   *  Falls back to the next stop itself when there's no previous stop to measure from. */
  lat: number | null;
  lon: number | null;
  /** The leg the estimate sits on, and how far along it (0-1). `prevStopNo` is null before the tram has
   *  been seen leaving a stop, where the position is the next stop exactly. */
  prevStopNo: number | null;
  prevStopName: string;
  progress: number;
  /** The GTFS trip this tram is running, and the shape to draw for it. Assigned centrally across the
   *  whole fleet so no two trams claim the same trip — see assignTramTrips. Null when the tram's stops
   *  match nothing confidently, or when another tram was a better fit for every trip it could have had. */
  tripId: string | null;
  shapeId: string | null;
  /** How `tripId` was arrived at, for the debug panel — this is a MATCH, not something either feed
   *  states, so its strength is otherwise invisible. Null when the tram has no trip. */
  tripMatch: {
    /** Which method found it. `stop pattern` compares the tram's whole TramTracker plan against the
     *  route's variants — strong. `stop + time` has only the stop it's heading for and the minute it's due
     *  there, used when TramTracker publishes no plan for the tram at all (the City Circle, whose per-tram
     *  endpoint returns nothing) — weaker, and the fields below are mostly null for it. */
    via: "stop pattern" | "stop + time";
    /** How far the chosen trip's schedule sits from the tram's own prediction at the reference stop. */
    deltaMs: number;
    /** Stops of the tram's own TramTracker plan the pattern had to contain, in order — the evidence. */
    planStops: number | null;
    /** Which index the pattern came from: today's timetable, or the whole catalogue (a real variant that
     *  isn't scheduled today, so its trip's times come from an expired service day). */
    tier: "today" | "catalogue" | null;
    /** How many trips of the matched pattern were in the running at all. */
    candidates: number | null;
    /** Which of this tram's OWN ranked candidates it ended up with. 1 = its first choice; anything higher
     *  means another tram took that trip first, so the fleet-wide settlement moved it down. */
    rank: number | null;
    /** The gap between its best and second-best candidate. A large margin means the choice was clear-cut;
     *  near zero means two trips fitted almost equally and the winner was near-arbitrary. Null when there
     *  was only one candidate. */
    marginMs: number | null;
  } | null;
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
  estimates: { stopId: string; estimated: string }[];
  /** The GTFS route_id for `routeNo`, resolved server-side. Null when the number has no GTFS route —
   *  without it the map can't attribute the tram to a route and won't draw it. */
  routeId: string | null;
  /** Direction of travel in degrees, derived from the route's own stop order: the bearing of the segment
   *  the tram is currently on (previous stop → next stop). TramTracker reports no bearing, and a tram
   *  from the sweep has no trip and so no shape for the map to infer one from — but the ordered stop
   *  coordinates are enough. Null when the direction is unknown (a stop serving both ways) or the stop
   *  has no neighbour to take a bearing from. */
  bearing: number | null;
  /** Runs this tram is scheduled to make AFTER its current one, in order.
   *
   *  TramTracker publishes no roster, but a scheduled departure on a stop board carries a VehicleNo — so a
   *  board names a tram for a run it hasn't started yet. The sweep sees each tram at many stops and used to
   *  keep only the soonest; the rest are its later runs. Live, 96 of 164 trams had a next run already
   *  visible this way, including ones that change route (a 72 becoming a 16 forty minutes later). */
  upcoming: TramService[];
  /** True when the GTFS-R feed named a DIFFERENT trip for this tram and the sweep's was used instead.
   *
   *  Every disagreement the stopping pattern could judge was the feed placing the tram on the opposite
   *  leg of its route, so an entry that got this wrong is not to be trusted about where the tram is
   *  either — the map draws the estimate instead, and keeps the reported position for the selected
   *  vehicle only, where the two can be compared. */
  feedTripReplaced: boolean;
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
  /** How many sweep stops saw it. 1 means a single sighting, so treat the direction as weaker evidence. */
  sightings: number;
};

/** A tram the boards named EARLIER in the session but not in this sweep: its last known identity, with
 *  no position. Kept so every surface can go on showing what TramTracker last said about a tram rather
 *  than falling back to a variant guessed off its GTFS shape — and so they all show the SAME thing.
 *  Overwritten whenever the boards name the tram again; never expired. */
export type RememberedTram = {
  vehicleNo: number;
  routeNo: string;
  headBoardRouteNo: string;
  destination: string;
  routeId: string | null;
  /** When the boards last showed this — the age of the claim, for a caller that wants to weigh it. */
  sightedAt: string;
};

export type TramSweep = {
  trams: TramSighting[];
  remembered: RememberedTram[];
  /** Sweep cost + freshness, so a caller can tell a fresh sweep from a cached one. */
  stopsPolled: number;
  /** When the positions were last re-interpolated. Moves on every GTFS-R poll, unlike `sweptAt`, which
   *  stays at the last board read — the observation these positions are extrapolated from. */
  positionsAt?: string;
  /** Boards that errored. Non-zero means this sweep saw less than it should have. */
  stopsFailed: number;
  sweptAt: string;
  durationMs: number;
};
