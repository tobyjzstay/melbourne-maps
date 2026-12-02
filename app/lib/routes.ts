import type { Route } from "@/types/route";
import { RouteType } from "@/types/gtfs";
import { COLORS } from "../constants";
import { MODE_COLORS } from "./modes";

export const ROUTE_ID_PREFIX = "aus:vic:vic-";

export function getRouteCode(route: Route): typeof route.shortName {
  const { shortName, type } = route;

  // Strip the modern prefix only if present: 2025 feeds name `aus:vic:vic-02-ABY-mjp-1` as
  // `1-ABY-mjp-11`, and substring() on the shorter form ate the whole string, throwing from toUpperCase
  // and taking the map down once the archive reached back that far.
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
  // Every caller is inside a render, so never throw: fall back to the short name, then to nothing.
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
