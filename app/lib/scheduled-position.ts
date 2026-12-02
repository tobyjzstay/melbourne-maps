import { gtfsLocalToUtcIso } from "./gtfs";

/** Where a vehicle should be, from its timetable and whatever lateness GTFS-R admits to. For non-tram
 *  modes: sampled live, TramTracker covers no trains or buses, and GTFS-R TripUpdates cover metro (12/12
 *  trips) and buses (11/12) but not V/Line or trams (0/12). The feed's own positions are old (median fix
 *  age 31s metro, 99s V/Line, 459s bus; past 300s isn't drawn).
 *
 *  Separate from tram-progress.ts: its stops are numeric TramTracker stop numbers, and it must infer
 *  dwells (one time per stop) where GTFS states arrival and departure. */

export type ScheduleStop = {
  arrival_time?: string | null;
  departure_time?: string | null;
  stop_id: string;
  stop_sequence: number;
};

/** `arrive` and `depart` differ where the schedule holds the vehicle. */
export type PlannedStop = {
  arrive: number;
  depart: number;
  seq: number;
  stopId: string;
};

/** The trip's stops as instants, from its timetable and the service date GTFS-R states for the run. Not
 *  "today": a 23:50 trip runs into the next day, stated as 24:10:00. gtfsLocalToUtcIso handles that and
 *  DST (a fixed +10 is an hour wrong half the year).
 *
 *  A stop with neither time (passed without a scheduled call) is dropped rather than inventing a leg
 *  boundary. */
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

/** How far the run has slipped from its timetable, in ms, or null when GTFS-R says nothing.
 *
 *  Interpolated between the two published stops bracketing `now`: TripUpdates cover a median of 8 of ~30
 *  stops for metro, 14 for bus, 3 for V/Line, so the last stop due is usually minutes behind,
 *  understating a slipping run's lateness and drawing it ahead of itself. Against fresh fixes it beat the
 *  single-stop rule in every mode (metro 306m → 293m, n=405; bus 321m → 298m, n=581; V/Line 855m → 638m,
 *  n=148), and averages away metro's whole-minute quantisation. Outside the bracket the nearest delay
 *  stands.
 *
 *  Null, not zero, with no delays, so the caller decides whether a pure-timetable position is worth
 *  drawing (V/Line publishes none and runs late). */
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
  // Each delay locates itself in time: the stop's timetabled time plus the delay is when the feed expects
  // the vehicle there. A departure delay counts against the departure, which differs only where the
  // schedule holds the vehicle (V/Line, by the whole station stand; see StopDelay).
  const dated: { at: number; delayMs: number }[] = [];
  for (const entry of delays) {
    if (entry.delay == null) continue;
    const stop = bySeq.get(entry.stopSequence);
    // A delay for a stop not in this plan says nothing about where the vehicle is on it.
    if (!stop) continue;
    const anchor = entry.from === "departure" ? stop.depart : stop.arrive;
    dated.push({
      at: anchor + entry.delay * 1000,
      delayMs: entry.delay * 1000,
    });
  }
  if (dated.length === 0) return null;
  dated.sort((left, right) => left.at - right.at);
  // The published stops either side of the vehicle: `before` is the freshest word on the run, and only
  // `after` carries lateness picked up since. (The old rule compared timetabled times against now and
  // fell back to the origin's 0 delay: half of all metro trains had no lateness applied.)
  let before: { at: number; delayMs: number } | null = null;
  let after: { at: number; delayMs: number } | null = null;
  for (const entry of dated) {
    // `dated` is in time order, so the first past `now` is the nearest ahead.
    if (entry.at <= now) before = entry;
    else after ??= entry;
  }
  if (!before) return (after ?? dated[0]).delayMs;
  if (!after || after.at <= before.at) return before.delayMs;
  const through = (now - before.at) / (after.at - before.at);
  return before.delayMs + (after.delayMs - before.delayMs) * through;
}

/** Where the trip should be at `now`, given its lateness: the leg and how far along (0 at `from`, 1 at
 *  `to`), placed along the shape as the tram sweep does. Inside a scheduled dwell it reads 0 at the stop,
 *  so it stays on the stop.
 *
 *  Null outside the trip's first departure and last arrival: a clamped position would park a marker on a
 *  terminus for as long as the feed mentioned the trip. */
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
    // `dwellMs` is the stand the schedule doesn't state: metro stop_times repeat one time for arrival and
    // departure, so the train would leave the instant it arrives (estimates sat a median 540m ahead of a
    // fresh fix). At the start of the leg, since a repeated time is the arrival. Trams put it at the far
    // end (TramTracker predicts arrival); see DWELL_MS in tram-progress.
    const stated = from.depart - from.arrive;
    const start = from.depart + Math.max(0, dwellMs - stated);
    const running = to.arrive - start;
    // No room left to run (a short hop, or a dwell longer than the leg): at `from` until the leg ends.
    const progress = running > 0 ? (at - start) / running : 0;
    return { from, to, progress: Math.min(1, Math.max(0, progress)) };
  }
  // Inside a dwell: between an arrival and its own departure, which no leg above covers.
  for (let index = 0; index + 1 < plan.length; index++)
    if (at >= plan[index].arrive && at <= plan[index].depart)
      return { from: plan[index], to: plan[index + 1], progress: 0 };
  return null;
}

/**
 * Whether the plan puts the run's last arrival more than `graceMs` behind us, allowing for `delayMs`
 * lateness (0 when GTFS-R published none, which is why the map also requires the vehicle to have gone
 * quiet).
 *
 * Needs no shape: the map's other cutoff derives an end from shape metadata, so a trip whose shape didn't
 * resolve could never be dropped (a `vic:02SUY:_:R:vpt._Sunbury_Z358_20260917` run sat on a 32-minute-old
 * position).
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
