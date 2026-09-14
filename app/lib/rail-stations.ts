import { isRailReplacementStop } from "./stop-name";
import { Feed } from "@/types/feed";
import { Stop } from "@/types/gtfs";

// Rail / regional-rail modes — the modes whose stops are grouped into a station (Metro + Regional).
export const RAIL_MODES = new Set<string>([Feed.Train, Feed.RegionalTrain]);

// A rail station: the parent station's rail platforms, plus its display name.
export type RailStation = { id: string; name: string; stops: Stop[] };

// The short station code from a parent-station id ("vic:rail:MCE" → "MCE"), for the station route-badge.
export const stationCode = (id: string) =>
  id.split(":").pop()?.toUpperCase() ?? "";

// Trim a platform stop name to the station name as a fallback when the parent station record isn't
// in stopMap (e.g. "Southern Cross Station/Platform 1" → "Southern Cross Station").
const stationNameFrom = (name: string | undefined) =>
  (name ?? "")
    .split("/")[0]
    .replace(/\s+Platform.*$/i, "")
    .trim();

// Group boardable rail/regional platforms by parent_station, keeping multi-platform stations. Shared
// by the station hull (app/stations.tsx) and the stop layer (app/map/stops.tsx, to label station
// platforms as "Platform X" instead of repeating the station name). Rail-replacement bus stops are
// excluded so they never widen a hull or count as platforms.
export function buildRailStations(
  stopMap: Map<string, Stop> | null | undefined,
): RailStation[] {
  if (!stopMap) return [];
  const groups = new Map<string, Stop[]>();
  stopMap.forEach((s) => {
    if (Number(s.location_type ?? 0) !== 0) return; // boardable stops only
    if (!s.parent_station || s.stop_lat == null || s.stop_lon == null) return;
    if (isRailReplacementStop(s)) return;
    if (!(s.modes ?? []).some((m) => RAIL_MODES.has(m))) return;
    const list = groups.get(s.parent_station);
    if (list) list.push(s);
    else groups.set(s.parent_station, [s]);
  });
  const out: RailStation[] = [];
  for (const [id, stops] of groups) {
    if (stops.length < 2) continue;
    const name =
      stopMap.get(id)?.stop_name || stationNameFrom(stops[0].stop_name);
    out.push({ id, name, stops });
  }
  return out;
}

// parent_station id → its RailStation, for looking one up by id (a station badge's `vic:rail:MCE`).
// buildRailStations scans every stop, so the index is cached against the stopMap instance it was built
// from — a WeakMap, so it's dropped with the map rather than pinning it. Single-platform stations aren't
// in here (buildRailStations keeps multi-platform ones only); callers fall back to the stop itself.
const stationIndexCache = new WeakMap<
  Map<string, Stop>,
  Map<string, RailStation>
>();

export function railStationIndex(
  stopMap: Map<string, Stop> | null | undefined,
): Map<string, RailStation> {
  if (!stopMap) return new Map();
  const hit = stationIndexCache.get(stopMap);
  if (hit) return hit;
  const index = new Map(
    buildRailStations(stopMap).map((station) => [station.id, station]),
  );
  stationIndexCache.set(stopMap, index);
  return index;
}
