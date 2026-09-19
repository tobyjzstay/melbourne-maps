import { gtfsLocalToUtcIso } from "./gtfs";

/** WHERE A VEHICLE SHOULD BE, from its timetable and whatever lateness GTFS-R admits to.
 *
 *  The tram sweep answers this question from TramTracker's stop boards, which is the best source there
 *  is — for trams. No other mode has one: sampled live, TramTracker covers no trains or buses, and PTV's
 *  GTFS-R TripUpdates cover metro trains (12 of 12 trips sampled) and buses (11 of 12) but not V/Line
 *  (0 of 12) and not trams (0 of 12). So for everything that isn't a tram the timetable is the plan, and
 *  the TripUpdates delay is how far the run has slipped from it — the same shape as the tram case, where
 *  one board prediction re-times a whole captured plan.
 *
 *  Worth having because the feed's own positions are old. Live, the median fix age is 31s for a metro
 *  train, 99s for V/Line and 459s for a bus, and anything past 300s isn't drawn at all — 377 buses and
 *  30 trains were in that state when this was written, present in the data and absent from the map.
 *
 *  Kept apart from tram-progress.ts, which answers the same question for trams, for two reasons: its
 *  plan stops are keyed by numeric TramTracker stop number where GTFS stop ids are strings, and its
 *  motion model has to INFER a dwell (TramTracker states one time per stop) where a GTFS schedule gives
 *  an arrival and a departure and so states dwells outright. */

/** One row of a trip's timetable, as stop_times stores it. */
export type ScheduleStop = {
  arrival_time?: string | null;
  departure_time?: string | null;
  stop_id: string;
  stop_sequence: number;
};

/** One timetabled stop as instants. `arrive` and `depart` differ where the schedule holds the vehicle. */
export type PlannedStop = {
  arrive: number;
  depart: number;
  seq: number;
  stopId: string;
};

/** The trip's stops as instants, from its timetable and the service date GTFS-R states for the run.
 *
 *  The service date matters and is not "today": a trip that started at 23:50 runs into the next calendar
 *  day, and GTFS states its later stops as 24:10:00 rather than rolling the date over. gtfsLocalToUtcIso
 *  handles both that and the DST offset, which a fixed +10 would get an hour wrong for half the year —
 *  an hour of schedule being several kilometres of vehicle.
 *
 *  A stop with neither time is dropped rather than guessed at: GTFS leaves times off stops a trip passes
 *  without a scheduled call, and inventing one would put a leg boundary where there is no information. */
export function schedulePlan(
  stops: ScheduleStop[],
  serviceDate: string,
): PlannedStop[] {
  const planned: PlannedStop[] = [];
  for (const stop of stops) {
    const arrivalText = stop.arrival_time ?? stop.departure_time;
    const departureText = stop.departure_time ?? stop.arrival_time;
    if (!arrivalText || !departureText) continue;
    const arriveIso = gtfsLocalToUtcIso(serviceDate, arrivalText);
    const departIso = gtfsLocalToUtcIso(serviceDate, departureText);
    if (!arriveIso || !departIso) continue;
    const arrive = Date.parse(arriveIso);
    const depart = Date.parse(departIso);
    if (!Number.isFinite(arrive) || !Number.isFinite(depart)) continue;
    planned.push({
      stopId: stop.stop_id,
      seq: stop.stop_sequence,
      arrive,
      // A schedule that departs before it arrives is a data error, not a negative dwell.
      depart: Math.max(arrive, depart),
    });
  }
  planned.sort((left, right) => left.seq - right.seq);
  return planned;
}

/** How far the run has slipped from its timetable, in ms, or null when GTFS-R says nothing about it.
 *
 *  INTERPOLATED between the two published stops that bracket `now`, rather than taken from one of them.
 *  TripUpdates cover a fraction of a trip — a median of 8 stops of ~30 for a metro train, 14 for a bus,
 *  3 for a V/Line run — so "the last stop the vehicle should have reached", which is what this did
 *  before, is usually a stop it left several minutes ago. On a run that is still slipping, that
 *  understates the lateness, and understating lateness draws the vehicle AHEAD of itself: the forward
 *  bias the dwell constant was quietly compensating for.
 *
 *  Measured against fresh fixes, interpolating beat the single-stop rule in every mode at every dwell
 *  value tried — 306m → 293m for metro (n=405), 321m → 298m for buses (n=581) and 855m → 638m for
 *  V/Line (n=148), before re-tuning the dwell on top. It also cancels some of the metro feed's
 *  quantisation: every metro delay it publishes is a whole number of minutes, so averaging two of them
 *  lands nearer the truth than either.
 *
 *  Outside the bracket — before the first published stop or after the last — the nearest published delay
 *  stands, since there is nothing to interpolate towards.
 *
 *  Null rather than zero for no delays at all, so the caller decides whether a pure-timetable position is
 *  worth drawing. It is not always: V/Line publishes no delays and runs late, so assuming zero there
 *  would draw a train where it was meant to be rather than anywhere it has been. */
export function scheduleDelayMs(
  delays: {
    delay: number | null;
    from?: "arrival" | "departure";
    stopSequence: number;
  }[],
  plan: PlannedStop[],
  now: number,
): number | null {
  const bySeq = new Map(plan.map((stop) => [stop.seq, stop]));
  // Each published delay LOCATES ITSELF in time: the stop's own timetabled time plus the delay is when
  // the feed expects the vehicle to be there. Sorting by that gives a timeline of the run as the feed
  // sees it, which is what the bracket below is found in.
  //
  // WHICH timetabled time depends on what the feed stated — a departure delay belongs against the
  // departure. It only differs where the schedule holds the vehicle, which is V/Line and nothing else,
  // and there it differs by the whole station stand (see StopDelay).
  const dated: { at: number; delayMs: number }[] = [];
  for (const entry of delays) {
    if (entry.delay == null) continue;
    const stop = bySeq.get(entry.stopSequence);
    // A delay for a stop this plan doesn't contain says nothing about where the vehicle is on it.
    if (!stop) continue;
    const anchor = entry.from === "departure" ? stop.depart : stop.arrive;
    dated.push({
      at: anchor + entry.delay * 1000,
      delayMs: entry.delay * 1000,
    });
  }
  if (dated.length === 0) return null;
  dated.sort((left, right) => left.at - right.at);
  // The two published stops either side of the vehicle. `before` is the freshest word on a run already
  // under way; `after` is where the feed expects it to get to next, which is the only thing that carries
  // any lateness the run has picked up since.
  //
  // The earlier rule took `before` alone. Both halves of THAT used to be wrong too: it tested the stop's
  // TIMETABLED time against now, so for a late run the stops it had not reached yet looked passed and it
  // took a delay from ahead of the vehicle; and when nothing qualified it fell back to the earliest stop
  // BY SEQUENCE — usually the origin, whose delay is 0 for a train that left on time and has slipped
  // since. Measured then, half of all metro trains had no lateness applied at all.
  let before: { at: number; delayMs: number } | null = null;
  let after: { at: number; delayMs: number } | null = null;
  for (const entry of dated) {
    // `dated` is in time order, so the first one past `now` is the nearest ahead.
    if (entry.at <= now) before = entry;
    else after ??= entry;
  }
  if (!before) return (after ?? dated[0]).delayMs;
  if (!after || after.at <= before.at) return before.delayMs;
  const through = (now - before.at) / (after.at - before.at);
  return before.delayMs + (after.delayMs - before.delayMs) * through;
}

/** Where the trip should be at `now`, given how late it is running: the leg it is on and how far along.
 *
 *  `progress` is 0 at `from` and 1 at `to`, so a caller places it along the shape between the two exactly
 *  as the tram sweep does. A vehicle inside a scheduled dwell reads as 0 at the stop it is sitting at,
 *  which keeps it ON the stop for as long as the timetable holds it there rather than creeping.
 *
 *  Null before the trip's first departure and after its last arrival: outside its own span the schedule
 *  has nothing to say about where the vehicle is, and a clamped position would park a marker on a
 *  terminus for as long as the feed kept mentioning the trip. */
export function planPosition(
  plan: PlannedStop[],
  delayMs: number,
  now: number,
  dwellMs = 0,
): { from: PlannedStop; progress: number; to: PlannedStop } | null {
  if (plan.length < 2) return null;
  const at = now - delayMs;
  if (at < plan[0].depart || at > plan[plan.length - 1].arrive) return null;
  for (let index = 0; index + 1 < plan.length; index++) {
    const from = plan[index];
    const to = plan[index + 1];
    if (at < from.depart) continue;
    if (at > to.arrive) continue;
    // `dwellMs` is the stand the schedule DOESN'T state. Melbourne's metro stop_times repeat one time
    // for arrival and departure at almost every station, so a plan built from them has the train
    // leaving the instant it arrives and moving for the whole leg — which draws it ahead of itself for
    // as long as it is really standing at the platform. Measured before this existed, metro estimates
    // sat a median 540m ahead of a fresh fix even when no lateness was in question.
    //
    // At the START of the leg, because a repeated time is the ARRIVAL: the train reaches the platform
    // then stands. (For trams the equivalent measurement put the stand at the far end instead, because
    // TramTracker states a predicted arrival and the tram waits there — same correction, opposite end,
    // for opposite semantics. See DWELL_MS in tram-progress.)
    const stated = from.depart - from.arrive;
    const start = from.depart + Math.max(0, dwellMs - stated);
    const running = to.arrive - start;
    // A leg with no room left to run (a short hop, or a dwell longer than the leg) has no fraction to
    // take: the vehicle is at `from` until the leg ends.
    const progress = running > 0 ? (at - start) / running : 0;
    return { from, to, progress: Math.min(1, Math.max(0, progress)) };
  }
  // Inside a dwell: `at` sits between an arrival and its own departure, which no leg above covers.
  for (let index = 0; index + 1 < plan.length; index++)
    if (at >= plan[index].arrive && at <= plan[index].depart)
      return { from: plan[index], to: plan[index + 1], progress: 0 };
  return null;
}

/**
 * Whether the plan puts this run's LAST arrival behind us by more than `graceMs` — the service is over
 * on its own timetable, allowing for whatever lateness `delayMs` states.
 *
 * This is the positive end-of-run signal the map lacked. Its existing cutoff derives an end from the
 * trip's shape METADATA (start + the shape's duration), so a trip whose shape doesn't resolve has no end
 * at all and its marker could never be dropped however old the fix was — a Sunbury run tagged
 * `vic:02SUY:_:R:vpt._Sunbury_Z358_20260917` sat on a 32-minute-old position for exactly that reason.
 * The plan needs no shape: it is the trip's own stop_times, so it answers for every trip we can schedule.
 *
 * `delayMs` is the run's known lateness, so a service running 20 minutes down is not called finished 20
 * minutes early. Where GTFS-R has published nothing, the caller passes 0 and this is the timetable's
 * word alone — which is why the map also requires the vehicle to have gone quiet before acting on it.
 */
export function planEnded(
  plan: PlannedStop[],
  delayMs: number,
  now: number,
  graceMs = 0,
): boolean {
  if (plan.length === 0) return false;
  return now - delayMs > plan[plan.length - 1].arrive + graceMs;
}
