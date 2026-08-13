import { Route, RouteType } from "@/types/gtfs";
import { COLORS } from "../constants";

export const ROUTE_ID_PREFIX = "aus:vic:vic-";

export function getRouteCode(route: Route): typeof route.route_short_name {
  const { route_short_name, route_type } = route;

  let routeCode;
  switch (route_type) {
    case RouteType.Tram:
    case RouteType.Rail:
    case RouteType.LongDistanceRail:
    case RouteType.RegionalCoach:
    case RouteType.UrbanRail:
      routeCode = route.route_id
        .substring(ROUTE_ID_PREFIX.length)
        .replace(/:$/, "")
        .split("-")[1];
      break;
    case RouteType.Bus:
    case RouteType.RegionalBus:
      if (route_short_name && route_short_name.length <= 3)
        routeCode = route_short_name;
      routeCode = route.route_id.split("-")[1];
      break;
    default:
      routeCode = route_short_name ?? "";
      break;
  }
  return routeCode.toUpperCase();
}

const { unknownRoute, unknownRouteText } = COLORS;

export function getRouteColors(route?: Route) {
  const { route_color, route_text_color } = route ?? {};

  return {
    color: normalise(route_color, unknownRoute),
    textColor: normalise(route_text_color, unknownRouteText),
  };
}

const normalise = (color: string | undefined, fallback: string) => {
  if (!color) return fallback;
  return color.startsWith("#") ? color : `#${color}`;
};
