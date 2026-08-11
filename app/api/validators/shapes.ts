import { Shape } from "@/types/gtfs";
import {
  assertLatitude,
  assertLongitude,
  assertNonNegativeFloat,
  assertNonNegativeInteger,
  assertText,
} from "../validator";

export function validateShapes(data: Shape[]): void {
  assertText(data, "shape_id");
  assertLatitude(data, "shape_pt_lat");
  assertLongitude(data, "shape_pt_lon");
  assertNonNegativeInteger(data, "shape_pt_sequence");
  assertNonNegativeFloat(data, "shape_dist_traveled", true);
}
