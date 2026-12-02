import { isRailReplacementStop } from "./stop-name";
import { Feed } from "@/types/feed";
import { Stop } from "@/types/stop";

// The modes whose stops are grouped into a station (Metro + Regional).
export const RAIL_MODES = new Set<string>([Feed.Train, Feed.RegionalTrain]);

export type RailStation = { id: string; name: string; stops: Stop[] };

// "vic:rail:MCE" → "MCE", for the station route-badge.
export const stationCode = (id: string) =>
  id.split(":").pop()?.toUpperCase() ?? "";

// Fallback when the parent station record isn't in stopMap: "Southern Cross Station/Platform 1" →
// "Southern Cross Station".
const stationNameFrom = (name: string | undefined) =>
  (name ?? "")
    .split("/")[0]
    .replace(/\s+Platform.*$/i, "")
    .trim();

// Boardable rail platforms grouped by parent_station, keeping multi-platform stations (for the station
// hull, and "Platform X" labels in the stop layer). Rail-replacement bus stops carry the Replacement Bus
// mode, never a rail one, so they never widen a hull or count as platforms.
export function buildRailStations(
  stopMap: Map<string, Stop> | null | undefined,
): RailStation[] {
  if (!stopMap) return [];
  const groups = new Map<string, Stop[]>();
  stopMap.forEach((s) => {
    if (Number(s.locationType ?? 0) !== 0) return; // boardable stops only
    if (!s.parentStation || s.lat == null || s.lon == null) return;
    if (!(s.modes ?? []).some((m) => RAIL_MODES.has(m))) return;
    const list = groups.get(s.parentStation);
    if (list) list.push(s);
    else groups.set(s.parentStation, [s]);
  });
  const out: RailStation[] = [];
  for (const [id, stops] of groups) {
    if (stops.length < 2) continue;
    const name = stopMap.get(id)?.name || stationNameFrom(stops[0].name);
    out.push({ id, name, stops });
  }
  return out;
}

// "9" before "10"; codeless/alpha codes last.
function platformOrder(code: string | undefined): number {
  const n = parseInt(code ?? "", 10);
  return Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
}

/**
 * The child platforms with a real platform_code, sorted by number. Many stations (e.g. Southern Cross)
 * have no per-platform codes, so they get no Platforms list; rail-replacement stops carry a bogus code
 * ("Replacement bus") and are excluded.
 *
 * Not beside <Platforms />: the search index, built on the server too, needs it, and a .tsx import would
 * drag React into a route handler.
 */
export function platformStops(stops: Stop[] | undefined): Stop[] {
  if (!stops) return [];
  return stops
    .filter((s) => !!s.platformCode && !isRailReplacementStop(s))
    .sort(
      (a, b) => platformOrder(a.platformCode) - platformOrder(b.platformCode),
    );
}
