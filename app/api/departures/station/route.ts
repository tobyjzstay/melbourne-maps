export const dynamic = "force-dynamic";

import { StationDeparturesResponse, StopDeparture } from "@/types/departures";
import { buildStopDepartures } from "../route";

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Merged next-departures board for a whole rail station: aggregates every platform stop's board
// (each built + cached per stop by buildStopDepartures) into one time-sorted list. Called by the
// station selection in the info panel. `stop_ids` is a comma-separated list of platform ids.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const stopIds = (url.searchParams.get("stop_ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (stopIds.length === 0)
    return json(JSON.stringify({ error: "stop_ids is required" }), 400);

  const windowMin = Number(url.searchParams.get("window") ?? 120) || 120;
  const limit = Number(url.searchParams.get("limit") ?? 100) || 100;

  // rebucket:false — this route already unions every platform and dedupes vehicles below, so per-platform
  // live re-bucketing (which the direct single-platform board does) would be redundant work here.
  const results = await Promise.all(
    stopIds.map((id) =>
      buildStopDepartures(id, { windowMin, limit, rebucket: false }),
    ),
  );

  const departures: StopDeparture[] = results
    .flatMap((r) => r.departures)
    .sort((a, b) =>
      (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled),
    );

  // A station's platforms share ONE PTV stop id, and PTV live matching runs per-platform-stop, so the same
  // live run can get tagged onto rows at different platforms (a P13 arrival borrowing the P14 Werribee
  // train). A physical vehicle is only ever one place: keep its vehicle/estimate on the row whose SCHEDULED
  // platform equals the departure's live platform (that's the one actually at it); the rest revert to
  // schedule-only. Rare tie (a genuine platform change with a competing phantom) → keep the earliest.
  const byVehicle = new Map<string, StopDeparture[]>();
  for (const d of departures) {
    if (!d.vehicleRef) continue;
    const g = byVehicle.get(d.vehicleRef);
    if (g) g.push(d);
    else byVehicle.set(d.vehicleRef, [d]);
  }
  for (const group of byVehicle.values()) {
    if (group.length < 2) continue;
    const atOwnPlatform = (d: StopDeparture) =>
      d.platform != null && d.platform === d.scheduledPlatform;
    const keep =
      group.find(atOwnPlatform) ??
      group.reduce((a, b) => (a.scheduled <= b.scheduled ? a : b));
    for (const d of group) {
      if (d === keep) continue;
      d.vehicleRef = null;
      d.vehicleNo = null;
      d.estimated = null;
      d.estimatedPtv = null;
      d.estimatedTt = null;
      d.platform = d.scheduledPlatform ?? null; // drop the borrowed live platform
    }
  }

  departures.length = Math.min(departures.length, limit);

  const source = results.some((r) => r.source === "tramtracker")
    ? "tramtracker"
    : results.some((r) => r.live)
      ? "ptv"
      : "schedule";

  return json(
    JSON.stringify({
      stopIds,
      live: source !== "schedule",
      source,
      departures,
    } satisfies StationDeparturesResponse),
  );
}
