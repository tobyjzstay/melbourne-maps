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
// station-cluster selection in the info panel. `stop_ids` is a comma-separated list of platform ids.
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

  const results = await Promise.all(
    stopIds.map((id) => buildStopDepartures(id, { windowMin, limit })),
  );

  const departures: StopDeparture[] = results
    .flatMap((r) => r.departures)
    .sort((a, b) =>
      (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled),
    )
    .slice(0, limit);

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
