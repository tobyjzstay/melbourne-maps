import { Route } from "@/types/gtfs";
import { RouteType } from "@/types/gtfs/route";
import { assertColor, assertEnum, assertText } from "../validator";

export function validateRoutes(data: Route[]): void {
  assertText(data, "route_id");
  assertText(data, "agency_id", true);
  // GTFS requires at least one of route_short_name / route_long_name to be present,
  // but allows either to be empty on its own.
  assertText(data, "route_short_name", true);
  assertText(data, "route_long_name", true);
  assertEnum(data, "route_type", RouteType);
  // Empty string is valid per spec (defaults to white / black).
  assertColor(data, "route_color");
  assertColor(data, "route_text_color");
}
