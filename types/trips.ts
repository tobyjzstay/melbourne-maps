import { Direction, WheelchairAccessible } from "@/types/common";
import { Route } from "./routes";
import { Shape } from "./shapes";

/**
 * Represents a transit trip.
 *
 * @see https://gtfs.org/documentation/schedule/reference/#tripstxt
 */
export type Trip = {
  route_id: Route["route_id"];
  service_id: string;
  trip_id: string;
  trip_headsign?: string;
  direction_id?: Direction;
  block_id?: string;
  shape_id?: Shape["shape_id"];
  wheelchair_accessible?: WheelchairAccessible;
};
