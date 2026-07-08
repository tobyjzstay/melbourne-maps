import { getStopsData } from "@/app/api/util";
import { getTimestamp } from "@/app/util";
import { PtvStop } from "@/types/runpattern";
import cache from "memory-cache";
import { PTV_TRAM_ROUTE_TYPE, ptvConfigured, ptvGet } from "../ptv";
import { getDirections, getTramRoutes } from "../runpattern";

// Stops served by a tram route, split by direction and expressed as GTFS
// stop_ids (so the client can match them against its stopMap by id, not name).
//
// The Timetable API is the source of the route→stop relationship, but it uses
// its own stop ids. GTFS stops embed the Timetable id in their stop_url
// (".../stop/<ttId>/..."), which gives an exact id-to-id bridge.

const DAY = 86_400_000;

type DirectionStops = {
  directionId: number;
  directionName: string;
  stopIds: string[]; // GTFS stop_ids, in stopping order
};

const json = (body: BodyInit, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "application/json" } });

// Timetable stop id → GTFS stop id, parsed from each GTFS stop's stop_url.
async function ttToGtfs(): Promise<Map<number, string>> {
  const cached = cache.get("tt-to-gtfs") as Map<number, string> | null;
  if (cached) return cached;
  const stops = await getStopsData();
  const map = new Map<number, string>();
  for (const s of stops) {
    const m = /\/stop\/(\d+)\//.exec(String(s.stop_url ?? ""));
    if (m) map.set(Number(m[1]), s.stop_id);
  }
  cache.put("tt-to-gtfs", map, DAY);
  return map;
}

export async function GET(request: Request) {
  const routeNumber = new URL(request.url).searchParams.get("route");
  if (!routeNumber) return json(JSON.stringify({ error: "route is required" }), 400);
  if (!ptvConfigured()) return json(JSON.stringify({ directions: [] as DirectionStops[] }));

  const cacheKey = `route-stops:${routeNumber}`;
  const cached = cache.get(cacheKey);
  if (cached) return json(cached);

  try {
    const route = (await getTramRoutes()).find((r) => r.route_number === routeNumber);
    if (!route) return json(JSON.stringify({ directions: [] as DirectionStops[] }));

    const [directions, idMap] = await Promise.all([getDirections(route.route_id), ttToGtfs()]);

    const result: DirectionStops[] = [];
    for (const dir of directions) {
      const data = await ptvGet<{ stops: PtvStop[] }>(
        `/v3/stops/route/${route.route_id}/route_type/${PTV_TRAM_ROUTE_TYPE}` +
          `?direction_id=${dir.direction_id}`,
      );
      const stopIds = (data.stops ?? [])
        .slice()
        .sort((a, b) => a.stop_sequence - b.stop_sequence)
        .map((s) => idMap.get(s.stop_id))
        .filter((id): id is string => Boolean(id));
      result.push({
        directionId: dir.direction_id,
        directionName: dir.direction_name,
        stopIds,
      });
    }

    const body = JSON.stringify({ directions: result });
    cache.put(cacheKey, body, DAY);
    return json(body);
  } catch (error) {
    console.error(getTimestamp(), "Failed to resolve route stops.", error);
    return json(JSON.stringify({ directions: [] as DirectionStops[] }));
  }
}
