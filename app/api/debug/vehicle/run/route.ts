export const dynamic = "force-dynamic";

import { getStopNames, stopTimesForTrip } from "@/app/api/util";
import { stopTimesForTripInArchives } from "@/app/api/gtfs-archive";
import { getTramStopNames } from "@/app/api/tramtracker/ws3";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { mainPatternPositions, orderRunStops } from "@/app/api/tram-runs";
import { tramDb } from "@/app/lib/tram-db";

// One run's detail: the stops TramTracker recorded, and the schedule of its matched trip. Split out from
// the listing because it is the only expensive part and is wanted one row at a time.

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const fleet = Number(params.get("fleet"));
  const from = Number(params.get("from"));
  if (!fleet || !from)
    return Response.json(
      { error: "Pass ?fleet=<number>&from=<epoch ms>" },
      { status: 400 },
    );

  const run = tramDb()
    .prepare(
      `SELECT route_no AS routeNo, service_day AS serviceDay, from_at AS startAt,
              to_at AS endAt, trip_id AS tripId
         FROM trip_run WHERE vehicle_no = ? AND from_at = ?`,
    )
    .get(fleet, from) as
    | {
        endAt: number;
        routeNo: string;
        serviceDay: string;
        startAt: number;
        tripId: string | null;
      }
    | undefined;
  if (!run) return Response.json({ error: "No such run" }, { status: 404 });

  const gtfsNames = getStopNames();
  const ttNames = await getTramStopNames();
  const nameOf = (stopId: string) =>
    ttNames[stopId] ?? gtfsNames.get(stopId) ?? stopId;
  const positionOf = mainPatternPositions(run.routeNo);

  // Bounded by the run's span on its own route: its start and end are its first and last call. Ordered by
  // orderRunStops, not `ORDER BY at` alone, which leaves tied-time stops backwards on a run descending
  // the axis (a spike at every tied minute in this chart).
  const stops = orderRunStops(
    (
      tramDb()
        .prepare(
          `SELECT stop_id AS stopId, at, heard_at AS heardAt, source
           FROM call
          WHERE vehicle_no = ? AND route_no = ? AND at BETWEEN ? AND ?
          ORDER BY at, heard_at`,
        )
        .all(fleet, run.routeNo, run.startAt, run.endAt) as {
        at: number;
        heardAt: number;
        source: string;
        stopId: string;
      }[]
    ).map((stop) => ({
      ...stop,
      name: nameOf(stop.stopId),
      position: positionOf(stop.stopId),
      source: stop.source === "plan" ? "plan" : "board",
    })),
  );

  // The service day is already settled by the match, so unlike the builder this needn't work it out.
  //
  // Falls back to the archived feeds when the pinned one doesn't know the trip: a run matched before a
  // bootstrap points into the feed current then, and PTV renumbers trip_ids between releases. See
  // gtfs-archive.
  const schedule = (tripId: string) => {
    const pinned = stopTimesForTrip(tripId);
    return pinned.length > 0 ? pinned : stopTimesForTripInArchives(tripId);
  };
  const scheduled =
    run.tripId && run.serviceDay
      ? schedule(run.tripId).flatMap((stop) => {
          const iso = gtfsLocalToUtcIso(run.serviceDay, stop.time);
          return iso
            ? [
                {
                  stopId: stop.stopId,
                  name: nameOf(stop.stopId),
                  at: Date.parse(iso),
                },
              ]
            : [];
        })
      : [];

  return Response.json({ stops, scheduled });
}
