import type { Route } from "@/types/route";
import { compareIconText } from "../filters/format";
import { isReplacementBus } from "../filters/groups";
import { stationCode } from "./rail-stations";
import { MODES } from "./modes";
import { getRouteCode } from "./routes";
import { Feed } from "@/types/feed";

// Shared ordering for the route/station badge grids (the stop panel's Connections, a disruption's
// Affected list), so an interchange reads the same in both.
//
// Mode first, in MODES order; within a mode, stations, then routes, then rail-replacement buses; then
// badge text, numerically-aware:
//
//   1  3  5  …   FSS  ALM  BEG  …   200  246  …
//   └─ trams ─┘  └─── metro train ───┘  └─ bus ─┘
//
// Stations lead because the interchange names the place. Replacement buses trail the lines they stand in
// for rather than interleaving a pink WER with an orange WER.

// Routes carry `feed` (the server's per-folder mode key); route_type is the fallback, which Feed's values
// derive from anyway.
const MODE_RANK = new Map<string, number>(
  MODES.map((mode, index) => [mode.feed, index]),
);
const UNRANKED = MODES.length; // anything unrecognised sorts after every known mode

function modeRank(route: Route): number {
  return (
    MODE_RANK.get(route.feed ?? String(route.type)) ??
    MODE_RANK.get(String(route.type)) ??
    UNRANKED
  );
}

// Every station we badge is a `vic:rail:*` parent station drawn with the UrbanRail treatment, even one
// only V/Line calls at.
const STATION_RANK = MODE_RANK.get(Feed.Train) ?? UNRANKED;

export type IconEntry =
  { kind: "route"; route: Route } | { kind: "station"; stopId: string };

function rankOf(entry: IconEntry): number {
  if (entry.kind === "station") return STATION_RANK;
  return modeRank(entry.route);
}

// Replacement buses carry `feed = 400`, so they sit in the metro-train group (deliberately: they're part
// of the train mode), after the lines they stand in for.
function withinMode(entry: IconEntry): number {
  if (entry.kind === "station") return 0;
  return isReplacementBus(entry.route) ? 2 : 1;
}

function textOf(entry: IconEntry): string {
  if (entry.kind === "station") return stationCode(entry.stopId);
  return getRouteCode(entry.route) ?? "";
}

/** Kind-prefixed, since a station id and a route_id are both arbitrary strings. Also the sort's
 *  last-resort tiebreak. */
export function iconKey(entry: IconEntry): string {
  if (entry.kind === "station") return `s:${entry.stopId}`;
  return `r:${entry.route.id}`;
}

/** Routes + stations in one grid order (see MODE_RANK). */
export function orderIcons(
  routes: Route[],
  stationIds: string[] = [],
): IconEntry[] {
  const entries: IconEntry[] = [
    ...stationIds.map((stopId): IconEntry => ({ kind: "station", stopId })),
    ...routes.map((route): IconEntry => ({ kind: "route", route })),
  ];
  return entries.sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      withinMode(a) - withinMode(b) ||
      compareIconText(textOf(a), textOf(b)) ||
      // Last resort, so the order is total and stable across renders.
      iconKey(a).localeCompare(iconKey(b)),
  );
}
