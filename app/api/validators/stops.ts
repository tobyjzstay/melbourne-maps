import { LocationType, GtfsStop, WheelchairBoarding } from "@/types/gtfs";
import {
  assertEnum,
  assertLatitude,
  assertLongitude,
  assertText,
  assertUniqueId,
  assertUrl,
} from "../validator";

export function validateStops(data: GtfsStop[]): void {
  assertUniqueId(data, "stop_id");
  assertText(data, "stop_name", true);
  assertLatitude(data, "stop_lat", true);
  assertLongitude(data, "stop_lon", true);
  assertUrl(data, "stop_url", true);
  assertEnum(data, "location_type", LocationType, true);
  assertText(data, "parent_station", true);
  assertEnum(data, "wheelchair_boarding", WheelchairBoarding, true);
  assertText(data, "level_id", true);
}
