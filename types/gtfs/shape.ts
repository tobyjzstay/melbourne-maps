import {
  Id,
  Latitude,
  Longitude,
  NonNegativeFloat,
  NonNegativeInteger,
} from "@/types/gtfs/common";

export type Shape = {
  shape_dist_traveled?: NonNegativeFloat;
  shape_id: Id;
  shape_pt_lat: Latitude;
  shape_pt_lon: Longitude;
  shape_pt_sequence: NonNegativeInteger;
};
