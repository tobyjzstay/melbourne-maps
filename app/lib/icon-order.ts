import { Route, RouteType } from "@/types/gtfs";
import { compareIconText } from "../filters/format";
import { isReplacementBus } from "../filters/groups";
import { stationCode } from "./rail-stations";
import { MODES } from "./modes";
import { getRouteCode } from "./routes";
import { Feed } from "@/types/feed";

// Shared ordering for the grids of route/station badges — the stop panel's Connections and a
// disruption's Affected list. Both used to sort differently (Connections by the map's z-order, Affected
// by badge text with stations bolted on the end), so the same interchange read differently depending on
// which panel you were looking at.
//
// The order is: MODE first, in the MODES order the rest of the app already presents modes in (tram →
// metro train → regional train → bus → …); then within a mode, stations, then routes, then any
// rail-replacement buses; then badge text numerically-aware. So a city stop reads:
//
//   1  3  5  …   FSS  ALM  BEG  …   200  246  …
//   └─ trams ─┘  └─── metro train ───┘  └─ bus ─┘
//
// Stations lead their mode group because the interchange names the place; the lines calling there are
// detail under it. Replacement buses trail it because they're a temporary stand-in for those lines —
// grouping them together reads as "these lines, and these bus services replacing them" rather than
// interleaving a pink WER with an orange WER.

// feed → its index in MODES. Routes carry `feed` (the server's per-folder mode key); fall back to the
// route_type, which is what Feed's values are derived from anyway.
const MODE_RANK = new Map<string, number>(
  MODES.map((mode, index) => [mode.feed, index]),
);
const UNRANKED = MODES.length; // anything unrecognised sorts after every known mode

function modeRank(route: Route): number {
  return (
    MODE_RANK.get(route.feed ?? String(route.route_type)) ??
    MODE_RANK.get(String(route.route_type)) ??
    UNRANKED
  );
}

// Railway stations sit in the metro-train group. Every station we badge is a `vic:rail:*` parent station,
// and both grids already draw them with the UrbanRail treatment, so this matches what's rendered even for
// a station only V/Line calls at.
const STATION_RANK = MODE_RANK.get(Feed.Train) ?? UNRANKED;

// One badge in the grid: a route, a railway station, or a service TramTracker names that the GTFS feed
// has no route for (bus 340) — number and mode only, which is enough to draw the badge.
export type IconEntry =
  | { kind: "route"; route: Route }
  | { kind: "station"; stopId: string }
  | { kind: "unmatched"; number: string; routeType: RouteType };

function rankOf(entry: IconEntry): number {
  if (entry.kind === "station") return STATION_RANK;
  if (entry.kind === "unmatched")
    return MODE_RANK.get(String(entry.routeType)) ?? UNRANKED;
  return modeRank(entry.route);
}

// Rank within a mode group: stations, then real routes, then rail-replacement buses. Replacement buses
// carry `feed = 400`, so they sit in the metro-train group rather than with the buses — that's deliberate
// (they're part of the train mode), but they should follow the lines they stand in for, not interleave.
function withinMode(entry: IconEntry): number {
  if (entry.kind === "station") return 0;
  // An unmatched number sorts among the real routes of its mode — it is one of that mode's services,
  // just one this feed can't name.
  if (entry.kind === "unmatched") return 1;
  return isReplacementBus(entry.route) ? 2 : 1;
}

function textOf(entry: IconEntry): string {
  if (entry.kind === "station") return stationCode(entry.stopId);
  if (entry.kind === "unmatched") return entry.number;
  return getRouteCode(entry.route) ?? "";
}

/** A stable React key for a grid cell — kind-prefixed, since a station id and a route_id are both
 *  arbitrary strings. Also the sort's last-resort tiebreak, so the order is total and stable. */
export function iconKey(entry: IconEntry): string {
  if (entry.kind === "station") return `s:${entry.stopId}`;
  if (entry.kind === "unmatched") return `u:${entry.routeType}:${entry.number}`;
  return `r:${entry.route.route_id}`;
}

/** Routes + stations merged into one grid order — see the note above. */
export function orderIcons(
  routes: Route[],
  stationIds: string[] = [],
  unmatched: { number: string; routeType: RouteType }[] = [],
): IconEntry[] {
  const entries: IconEntry[] = [
    ...stationIds.map((stopId): IconEntry => ({ kind: "station", stopId })),
    ...routes.map((route): IconEntry => ({ kind: "route", route })),
    ...unmatched.map(({ number, routeType }): IconEntry => ({
      kind: "unmatched",
      number,
      routeType,
    })),
  ];
  return entries.sort(
    (a, b) =>
      rankOf(a) - rankOf(b) ||
      withinMode(a) - withinMode(b) ||
      compareIconText(textOf(a), textOf(b)) ||
      // Last resort so the order is total and stable across renders.
      iconKey(a).localeCompare(iconKey(b)),
  );
}
