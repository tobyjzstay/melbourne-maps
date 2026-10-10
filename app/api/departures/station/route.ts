export const dynamic = "force-dynamic";

import { StationDeparturesResponse } from "@/types/departures";
import { withVariantVerdict } from "@/app/api/util";
import { buildStationUnion, getBoard, stationScheduleRows } from "../route";

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

// Merged next-departures board for a whole rail station: one time-sorted list built from every platform's
// schedule with a single PTV overlay (buildStationUnion). Called by the station selection in the info
// panel. `stop_ids` is a comma-separated list of platform ids.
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

  const cacheKey = `station:${[...stopIds].sort().join(",")}:${windowMin}:${limit}`;
  const byTime = (
    a: { estimated: string | null; scheduled: string },
    b: typeof a,
  ) => (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled);

  // getBoard gives stale-while-revalidate + schedule-first: a cold station returns the pure GTFS schedule
  // instantly (pending) while the single-PTV-pass overlay builds in the background, so the click never
  // blocks on the ~1–2s (up to 6s flaky) PTV call. One station-wide overlay keeps each departure — matched
  // by destination — on exactly one platform.
  const result = await getBoard<StationDeparturesResponse>(
    cacheKey,
    async () => {
      const { rows, live, source } = await buildStationUnion(stopIds, {
        windowMin,
        limit,
      });
      return {
        stopIds,
        live,
        source,
        departures: [...rows].sort(byTime).slice(0, limit),
      };
    },
    () => ({
      stopIds,
      live: false,
      source: "schedule",
      departures: stationScheduleRows(stopIds, windowMin, limit)
        .sort(byTime)
        .slice(0, limit),
      pending: true,
    }),
  );

  // See the stop board: stamped at the boundary, off a cached body.
  return json(
    JSON.stringify({
      ...result,
      departures: await withVariantVerdict(result.departures),
    }),
  );
}
