export const dynamic = "force-dynamic";

import { tramDb } from "@/app/lib/tram-db";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { emptySweep, sweepFromArchive } from "@/app/api/history-sweep";
import { getFleet } from "@/app/lib/fleet";
import { RouteType } from "@/types/gtfs";

/** A service day, YYYYMMDD, as the local date it started on. Assumes AEST (+10), wrong in DST. */
const dayLabel = (day: string) =>
  day.length === 8
    ? new Date(
        `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00+10:00`,
      ).toLocaleDateString("en-AU", {
        weekday: "long",
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : "unmatched";

// One vehicle's whole history: every trip it has run, grouped by service day and then into blocks of
// consecutive runs on one route (route 96 for three hours, 86 for two, 96 again). A block changing route
// mid-day is either a real service change or the matcher losing the tram, and the two look different.
//
// A row is what `pnpm build:tram-runs` concluded. Its stops and the trip's schedule are per-run detail,
// fetched by the sibling route when a row is opened, so listing a month stays one small query.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // Debug time travel: with `at`, the clock and the sweep come from the archive instead of the wire; the
  // recorded runs and schedule are already historical. See app/hooks/useHistory.ts.
  const atRaw = Number(params.get("at"));
  const at = Number.isFinite(atRaw) && atRaw > 0 ? atRaw : null;
  const fleet = Number(params.get("fleet"));
  const now = at ?? Date.now();
  if (!fleet)
    return Response.json(
      { now, error: "Pass ?fleet=<number>" },
      { status: 400 },
    );

  const sweep =
    at == null
      ? await sweepLiveTrams()
      : ((await sweepFromArchive(at)) ?? emptySweep(at));
  const liveTram = sweep.trams.find((tram) => tram.vehicleNo === fleet);

  const rows = tramDb()
    .prepare(
      `SELECT route_no AS routeNo, service_day AS serviceDay,
              from_at AS startAt, to_at AS endAt, stops, segments,
              tt_headboard AS ttHeadboard, tt_headsign AS ttHeadsign, up,
              trip_id AS tripId, shape_id AS shapeId,
              gtfs_headboard AS gtfsHeadboard, gtfs_headsign AS destination,
              via, tier, score, delta_ms AS deltaMs,
              first_stop AS firstStop, last_stop AS lastStop, out_of_order AS outOfOrder
         FROM trip_run WHERE vehicle_no = ? ORDER BY from_at`,
    )
    .all(fleet) as (Record<string, unknown> & {
    endAt: number;
    routeNo: string;
    serviceDay: string;
    startAt: number;
    up: number | null;
  })[];

  // Blocks are the tram's shifts, not a grouping by route: a route change ends a block, and returning to
  // the same route later starts another.
  type Run = Omit<(typeof rows)[number], "up"> & { up: boolean | null };
  type Block = { endAt: number; routeNo: string; runs: Run[]; startAt: number };
  type Day = {
    blocks: Block[];
    day: string;
    endAt: number;
    label: string;
    matched: number;
    routes: string[];
    startAt: number;
    trips: number;
  };
  const days: Day[] = [];
  for (const row of rows) {
    const run: Run = { ...row, up: row.up == null ? null : row.up === 1 };
    let day = days[days.length - 1];
    // An unmatched run has no service day, so it stays in the section it falls in chronologically rather
    // than splitting the tram's day. Only one with no preceding day at all opens a section.
    const sameDay =
      day && (row.serviceDay === "" || day.day === row.serviceDay);
    if (!sameDay) {
      day = {
        day: row.serviceDay,
        label: dayLabel(row.serviceDay),
        trips: 0,
        matched: 0,
        routes: [],
        startAt: row.startAt,
        endAt: row.endAt,
        blocks: [],
      };
      days.push(day);
    }
    day!.trips++;
    if (row.tripId) day!.matched++;
    if (!day!.routes.includes(row.routeNo)) day!.routes.push(row.routeNo);
    day!.endAt = Math.max(day!.endAt, row.endAt);
    const block = day!.blocks[day!.blocks.length - 1];
    if (block && block.routeNo === row.routeNo) {
      block.runs.push(run);
      block.endAt = Math.max(block.endAt, row.endAt);
    } else
      day!.blocks.push({
        routeNo: row.routeNo,
        startAt: row.startAt,
        endAt: row.endAt,
        runs: [run],
      });
  }

  // Routes the tram was seen on, from observations rather than built trips: trips exist only after `pnpm
  // build:tram-runs`, so 334 of 357 uncovered (vehicle, route, day) groups were simply today's.
  //
  // Two sources, because they answer for different trams. Calls are the tram at a stop, only where
  // TramTracker gave a prediction; sightings are the fleet endpoint answering at all, the only trace of a
  // tram that gave none (1,753 stints have no call behind them, tram 7002's whole week among them). A tram
  // off the roster shows up only in calls, from a stop board naming it.
  //
  // Grouped by a day starting 03:00 Melbourne, since `trip_run.service_day` comes from the matched trip's
  // calendar and observations have none. The SQL's +7 hours (AEST +10, minus 3) is serviceDayOf's rule,
  // which writes sighting.day; a test checks they agree.
  type Group = {
    calls: number;
    day: string;
    firstAt: number;
    lastAt: number;
    routeNo: string;
    scans: number;
    withStops: number;
  };
  const groups = new Map<string, Group>();
  const group = (
    day: string,
    routeNo: string,
    firstAt: number,
    lastAt: number,
  ) => {
    const key = `${day}|${routeNo}`;
    let found = groups.get(key);
    if (!found)
      groups.set(
        key,
        (found = {
          day,
          routeNo,
          calls: 0,
          scans: 0,
          withStops: 0,
          firstAt,
          lastAt,
        }),
      );
    found.firstAt = Math.min(found.firstAt, firstAt);
    found.lastAt = Math.max(found.lastAt, lastAt);
    return found;
  };

  for (const row of tramDb()
    .prepare(
      `SELECT route_no AS routeNo,
              strftime('%Y%m%d', heard_at / 1000, 'unixepoch', '+7 hours') AS day,
              COUNT(*) AS calls, MIN(heard_at) AS firstAt, MAX(heard_at) AS lastAt
         FROM call WHERE vehicle_no = ?
        GROUP BY day, routeNo`,
    )
    .all(fleet) as (Group & { calls: number })[])
    group(row.day, row.routeNo, row.firstAt, row.lastAt).calls += row.calls;

  for (const row of tramDb()
    .prepare(
      `SELECT route_no AS routeNo, day, SUM(scans) AS scans, SUM(with_stops) AS withStops,
              MIN(first_at) AS firstAt, MAX(last_at) AS lastAt
         FROM sighting WHERE vehicle_no = ?
        GROUP BY day, routeNo`,
    )
    .all(fleet) as (Group & { scans: number; withStops: number })[]) {
    const found = group(row.day, row.routeNo, row.firstAt, row.lastAt);
    found.scans += row.scans;
    found.withStops += row.withStops;
  }

  // By time overlap on the same route, not by day key: the keys differ (see above) and an unmatched run's
  // is empty.
  const routesSeen = [...groups.values()]
    .sort((a, b) => a.day.localeCompare(b.day) || a.firstAt - b.firstAt)
    .map((found) => ({
      ...found,
      runs: rows.filter(
        (run) =>
          run.routeNo === found.routeNo &&
          run.startAt <= found.lastAt &&
          run.endAt >= found.firstAt,
      ).length,
    }));

  const built = tramDb()
    .prepare("SELECT MAX(built_at) AS at FROM trip_run")
    .get() as { at: number | null };

  return Response.json({
    now,
    fleet,
    fleetClass: getFleet(RouteType.Tram, String(fleet))?.label ?? null,
    builtAt: built.at,
    trips: rows.length,
    days,
    routesSeen,
    // What the running sweep currently believes: the only live-derived part, kept separate for comparison.
    live: liveTram
      ? {
          routeNo: liveTram.routeNo,
          headBoardRouteNo: liveTram.headBoardRouteNo,
          destination: liveTram.destination,
          up: liveTram.up,
          nextStopName: liveTram.nextStopName,
          prevStopName: liveTram.prevStopName,
          tripId: liveTram.tripId,
          shapeId: liveTram.shapeId,
          via: liveTram.tripMatch?.via ?? null,
          tier: liveTram.tripMatch?.tier ?? null,
          score: liveTram.tripMatch?.score ?? null,
          deltaMs: liveTram.tripMatch?.deltaMs ?? null,
          planKnown: liveTram.planKnown,
          runStartKnown: liveTram.runStartKnown,
          atLayover: liveTram.atLayover,
          sightings: liveTram.sightings,
          estimates: liveTram.estimates.length,
        }
      : null,
    sweptAt: sweep.sweptAt,
  });
}
