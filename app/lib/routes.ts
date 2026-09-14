import { Route, RouteType } from "@/types/gtfs";
import { COLORS } from "../constants";
import { MODE_COLORS } from "./modes";

export const ROUTE_ID_PREFIX = "aus:vic:vic-";

export function getRouteCode(route: Route): typeof route.route_short_name {
  const { route_short_name, route_type } = route;

  // The id with the modern prefix stripped, IF it has one. Feeds from 2025 name the same route
  // `1-ABY-mjp-11` where today's name it `aus:vic:vic-02-ABY-mjp-1`, and substring() on the shorter form
  // ate the whole string — leaving nothing to split, an undefined code, and a TypeError out of
  // toUpperCase that took the whole map down when the archive first reached back that far. Both forms
  // carry the line code in the same place once the prefix question is settled.
  const body = route.route_id.startsWith(ROUTE_ID_PREFIX)
    ? route.route_id.substring(ROUTE_ID_PREFIX.length)
    : route.route_id;

  let routeCode;
  switch (route_type) {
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
      if (route_short_name && route_short_name.length <= 3)
        routeCode = route_short_name;
      else routeCode = route.route_id.split("-")[1];
      break;
    default:
      routeCode = route_short_name ?? "";
      break;
  }
  // A route icon with no code is a cosmetic problem; a throw here is not, because every caller is inside
  // a render. An id this cannot read falls back to the route's own short name, then to nothing.
  return (routeCode ?? route_short_name ?? "").toUpperCase();
}

export function getRouteColors(
  route: Route | undefined,
  routeType?: RouteType,
) {
  const { route_color, route_text_color } = route ?? {};
  const { color: unknownColor, text: unknownTextColor } = COLORS.unknown;

  const modeColor = MODE_COLORS.get(route?.feed ?? String(routeType ?? ""));

  return {
    color: normalise(route_color, modeColor ?? unknownColor),
    textColor: normalise(route_text_color, unknownTextColor),
  };
}

const normalise = (color: string | undefined, fallback: string) => {
  if (!color) return fallback;
  return color.startsWith("#") ? color : `#${color}`;
};
