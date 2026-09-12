export const dynamic = "force-dynamic";

import { buildStationUnion } from "@/app/api/departures/route";
import type { StationDeparturesResponse } from "@/types/departures";

// A whole rail station's merged board as it stood at `?at=`, standing in for /api/departures/station.
//
// Schedule only, and unavoidably so: a station's live data is the PTV overlay, and PTV is not archived.
// The rows are real — that service really was timetabled through there at that minute — but nothing says
// whether it ran late, and the platform shown is the scheduled one. See the sibling route for the mode
// breakdown.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const at = Number(params.get("at"));
  const stopIds = (params.get("stop_ids") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  if (stopIds.length === 0)
    return Response.json({ error: "stop_ids is required" }, { status: 400 });
  if (!Number.isFinite(at))
    return Response.json({ error: "at must be epoch ms" }, { status: 400 });

  const windowMin = Number(params.get("window") ?? 120) || 120;
  const limit = Number(params.get("limit") ?? 100) || 100;
  const { rows, live, source } = await buildStationUnion(stopIds, {
    windowMin,
    limit,
    at,
  });
  const body: StationDeparturesResponse = {
    stopIds,
    live,
    source,
    departures: rows
      .sort((a, b) =>
        (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled),
      )
      .slice(0, limit),
  };
  return Response.json(body);
}
