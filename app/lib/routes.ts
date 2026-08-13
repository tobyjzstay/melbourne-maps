import { Route } from "@/types/gtfs";
import { COLORS } from "../constants";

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
