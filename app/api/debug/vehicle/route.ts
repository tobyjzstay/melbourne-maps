export const dynamic = "force-dynamic";

import { tramDb } from "@/app/lib/tram-db";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import { emptySweep, sweepFromArchive } from "@/app/api/history-sweep";
import { getFleet } from "@/app/lib/fleet";
import { RouteType } from "@/types/gtfs";

// One vehicle's whole history, as the store holds it: every trip it has run, grouped by service day and
// then into blocks of consecutive runs on one route.
//
// No lookback window any more. The old page asked for "the last N hours" because every request re-read
// the archive and the cost grew with the window; now the runs are a table, so the honest answer is all of
// them. The shape follows how a tram's day actually reads — 5 September, route 96 for three hours, route
// 86 for two, route 96 again — which is the unit you tag against: a block that changes route mid-day is
// either a real service change or the matcher losing the tram, and the two look different.
//
// A row here is what `pnpm build:tram-runs` concluded. Its stops and the trip's schedule are NOT included:
// they are per-run detail, fetched by the sibling route when a row is opened, so listing a month of a
// tram's work stays a single small query.

/** A service day, YYYYMMDD, as the local date it started on. */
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

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // Debug time travel: with `at` the page is asking what we HAD at that instant, so the clock and the
  // sweep both come from the archive instead of the wire. Everything else — the recorded runs, the
  // schedule — is already historical and unaffected. See app/hooks/useHistory.ts.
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

  // Days in the order they happened, and inside each, blocks of consecutive runs on one route. A route
  // change ends a block; coming back to the same route later starts another, which is the point — the
  // blocks are the tram's shifts, not a grouping by route.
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
    // An unmatched run has no service day of its own, so it stays in the section it falls in
    // chronologically rather than breaking the tram's day in half. Only a run with no preceding day at
    // all opens a section of its own.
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

  // Routes the tram was SEEN on, from what was observed rather than from trips built out of it.
  //
  // A trip only exists once `pnpm build:tram-runs` has made one, so the page is blank for everything the
  // sweep has seen since the last build — measured now, 334 of 357 uncovered (vehicle, route, day)
  // groups are simply today's, and four trams watched all day today have no runs at all and so no page
  // to speak of. The remaining 23 are on built days: observations the matcher could not form a run from.
  // Either way the route is the one thing an observation always carries, so it can be reported when the
  // trip cannot.
  //
  // Two sources, because they answer for different trams. CALLS are the tram at a stop, and only exist
  // where TramTracker gave a prediction to place; SIGHTINGS are the fleet endpoint answering at all, and
  // are the only trace of a tram that gave none — 1,753 stints in the store have not one call behind
  // them, tram 7002's whole week among them. A tram under test is the same shape, which is when this
  // matters most. Neither subsumes the other: a tram off the roster is never polled by number and shows
  // up only in calls, from a stop board naming it.
  //
  // Both are grouped by a day that starts at 03:00 Melbourne, because an observation has no service day
  // of its own: `trip_run.service_day` comes from the MATCHED TRIP's GTFS calendar (and is empty when
  // nothing matched), so there is no such key here to reuse. sighting_row.day is written by
  // serviceDayOf; the SQL below is the same rule, and there is a test that they agree. (+10 not +11: the
  // whole file assumes AEST, see dayLabel — wrong for the DST half of the year, and worth fixing in one
  // place.)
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

  // Whether any run covers a group, decided by TIME OVERLAP on the same route rather than by matching
  // the two day keys — they are different keys (see above) and an unmatched run's is empty, so comparing
  // them would report "no trip" for runs that plainly exist.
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
    // What the running sweep currently believes, for comparison — the only part of this that IS derived
    // live, and kept separate for exactly that reason.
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
