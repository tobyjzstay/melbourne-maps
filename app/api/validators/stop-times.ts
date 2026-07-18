import { StopTime } from "@/types/gtfs";
import { DropOffType, PickupType } from "@/types/gtfs/stop-time";
import { assertEnum, assertNonNegativeFloat, assertNonNegativeInteger, assertText, assertTime } from "../validator";

export function validateStopTimes(data: StopTime[]): void {
  assertText(data, "trip_id");
  assertTime(data, "arrival_time", true);
  assertTime(data, "departure_time", true);
  assertText(data, "stop_id", true);
  assertNonNegativeInteger(data, "stop_sequence");
  assertText(data, "stop_headsign", true);
  assertEnum(data, "pickup_type", PickupType, true);
  assertEnum(data, "drop_off_type", DropOffType, true);
  assertNonNegativeFloat(data, "shape_dist_traveled", true);
}
