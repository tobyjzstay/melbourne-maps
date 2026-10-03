import type { Route } from "@/types/route";
import { RouteType } from "@/types/gtfs";
import { COLORS } from "../constants";
import { MODE_COLORS } from "./modes";

export const ROUTE_ID_PREFIX = "aus:vic:vic-";

export function getRouteCode(route: Route): typeof route.shortName {
  const { shortName, type } = route;

  // The id with the modern prefix stripped, IF it has one. Feeds from 2025 name the same route
  // `1-ABY-mjp-11` where today's name it `aus:vic:vic-02-ABY-mjp-1`, and substring() on the shorter form
  // ate the whole string — leaving nothing to split, an undefined code, and a TypeError out of
  // toUpperCase that took the whole map down when the archive first reached back that far. Both forms
  // carry the line code in the same place once the prefix question is settled.
  const body = route.id.startsWith(ROUTE_ID_PREFIX)
    ? route.id.substring(ROUTE_ID_PREFIX.length)
    : route.id;

  let routeCode;
  switch (type) {
    case RouteType.Tram:
    case RouteType.Rail:
    case RouteType.LongDistanceRail:
    case RouteType.RegionalCoach:
    case RouteType.UrbanRail:
    case RouteType.ReplacementBus:
      routeCode = body.replace(/:$/, "").split("-")[1];
      break;
    case RouteType.Bus:
    case RouteType.RegionalBus:
      if (shortName && shortName.length <= 3)
        routeCode = shortName;
      else routeCode = route.id.split("-")[1];
      break;
    default:
      routeCode = shortName ?? "";
      break;
  }
  // A route icon with no code is a cosmetic problem; a throw here is not, because every caller is inside
  // a render. An id this cannot read falls back to the route's own short name, then to nothing.
  return (routeCode ?? shortName ?? "").toUpperCase();
}

export function getRouteColors(
  route: Route | undefined,
  routeType?: RouteType,
) {
  const { color, textColor } = route ?? {};
  const { color: unknownColor, text: unknownTextColor } = COLORS.unknown;

  const modeColor = MODE_COLORS.get(route?.feed ?? String(routeType ?? ""));

  return {
    color: normalise(color, modeColor ?? unknownColor),
    textColor: normalise(textColor, unknownTextColor),
  };
}

const normalise = (color: string | undefined, fallback: string) => {
  if (!color) return fallback;
  return color.startsWith("#") ? color : `#${color}`;
};
