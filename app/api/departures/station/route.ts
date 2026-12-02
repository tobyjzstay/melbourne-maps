export const dynamic = "force-dynamic";

import { StationDeparturesResponse } from "@/types/departures";
import { getStopCoords, withVariantVerdict } from "@/app/api/util";
import { buildStationUnion, getBoard, stationScheduleRows } from "../route";

const json = (body: string, status = 200) =>
  new Response(body, {
    status,
    headers: { "Content-Type": "application/json" },
  });

const MAX_PLATFORMS = 32;

// Merged next-departures board for a whole rail station: every platform's schedule with a single PTV
// overlay (buildStationUnion). `stop_ids` is a comma-separated list of platform ids.
export async function GET(request: Request) {
  const url = new URL(request.url);
  // Real stops only, and a station's worth (Flinders Street has 16 platforms): each list is a cache entry.
  const known = getStopCoords();
  const stopIds = [
    ...new Set(
      (url.searchParams.get("stop_ids") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter((id) => known.has(id)),
    ),
  ];
  if (stopIds.length === 0 || stopIds.length > MAX_PLATFORMS)
    return json(JSON.stringify({ error: "stop_ids is required" }), 400);

  // Fixed for the same reason as the stop board's.
  const windowMin = 120;
  const limit = 100;

  const cacheKey = `station:${[...stopIds].sort().join(",")}:${windowMin}:${limit}`;
  const byTime = (
    a: { estimated: string | null; scheduled: string },
    b: typeof a,
  ) => (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled);

  // A cold station returns the pure schedule instantly (pending) while the PTV overlay builds in the
  // background, so the click never blocks on the ~1–2s (up to 6s) PTV call. One station-wide overlay keeps
  // each departure, matched by destination, on exactly one platform.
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

  // Stamped on a copy, not the cached body (as the stop board does).
  return json(
    JSON.stringify({
      ...result,
      departures: await withVariantVerdict(result.departures),
    }),
  );
}
