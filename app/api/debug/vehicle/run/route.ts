export const dynamic = "force-dynamic";

import { getStopNames, stopTimesForTrip } from "@/app/api/util";
import { stopTimesForTripInArchives } from "@/app/api/gtfs-archive";
import { getTramStopNames } from "@/app/api/tramtracker/ws3";
import { gtfsLocalToUtcIso } from "@/app/lib/gtfs";
import { mainPatternPositions, orderRunStops } from "@/app/api/tram-runs";
import { tramDb } from "@/app/lib/tram-db";

// One run's detail: the stops TramTracker recorded, and the schedule of the trip it was matched to.
//
// Split out from the listing because it is the only expensive part and it is only ever wanted one row at
// a time. Neither half needs the archive re-read or the run re-matched: the recorded stops are a query
// against the calls the run spans, and the schedule follows from the trip id and the service day the
// match already settled on.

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

  // The run's own calls. Bounded by the run's span on its own route, which is how the run was defined in
  // the first place — its start and end ARE the first and last call it holds.
  // Ordered by the same rule the builder uses, not by the query alone: `ORDER BY at` leaves stops sharing
  // a time in the store's order, which on a run descending the axis is backwards — and this chart is
  // exactly where that showed, as a spike at every tied minute. See orderRunStops.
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

  // The matched trip's schedule as real instants. The service day is already settled, so unlike the
  // builder this doesn't have to work out which day the trip belongs to.
  //
  // Falls back to the archived feeds when the pinned one doesn't know the trip. A run matched before a
  // bootstrap points into the feed that was current THEN, and PTV renumbers trip_ids between releases —
  // so without this the chart drew a run's recorded stops with nothing to judge them against, for every
  // run on the wrong side of the cut. See gtfs-archive.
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
