import { Trip } from "@/types/gtfs";
import { BikesAllowed, Direction, WheelchairAccessible } from "@/types/gtfs/trip";
import { assertEnum, assertText, assertUniqueId } from "../validator";

export function validateTrips(data: Trip[]): void {
  assertText(data, "route_id");
  assertText(data, "service_id");
  assertUniqueId(data, "trip_id");
  assertText(data, "trip_headsign", true);
  assertEnum(data, "direction_id", Direction, true);
  assertText(data, "block_id", true);
  assertText(data, "shape_id", true);
  assertEnum(data, "wheelchair_accessible", WheelchairAccessible, true);
  assertEnum(data, "bikes_allowed", BikesAllowed, true);
}
