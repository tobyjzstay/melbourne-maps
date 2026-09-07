export const dynamic = "force-dynamic";

import { tramDb } from "@/app/lib/tram-db";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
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
  const fleet = Number(params.get("fleet"));
  const now = Date.now();
  if (!fleet)
    return Response.json({ now, error: "Pass ?fleet=<number>" }, { status: 400 });

  const sweep = await sweepLiveTrams();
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
    routeNo: string;
    serviceDay: string;
    startAt: number;
    endAt: number;
    up: number | null;
  })[];

  // Days in the order they happened, and inside each, blocks of consecutive runs on one route. A route
  // change ends a block; coming back to the same route later starts another, which is the point — the
  // blocks are the tram's shifts, not a grouping by route.
  type Run = Omit<(typeof rows)[number], "up"> & { up: boolean | null };
  type Block = { routeNo: string; startAt: number; endAt: number; runs: Run[] };
  type Day = {
    day: string;
    label: string;
    trips: number;
    matched: number;
    routes: string[];
    startAt: number;
    endAt: number;
    blocks: Block[];
  };
  const days: Day[] = [];
  for (const row of rows) {
    const run: Run = { ...row, up: row.up == null ? null : row.up === 1 };
    let day = days[days.length - 1];
    // An unmatched run has no service day of its own, so it stays in the section it falls in
    // chronologically rather than breaking the tram's day in half. Only a run with no preceding day at
    // all opens a section of its own.
    const sameDay = day && (row.serviceDay === "" || day.day === row.serviceDay);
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
