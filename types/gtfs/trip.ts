import { Calendar } from "@/types/gtfs/calendar";
import { CalendarDate } from "@/types/gtfs/calendar-date";
import { Id, Text, UniqueId } from "@/types/gtfs/common";
import { Route } from "@/types/gtfs/route";
import { Shape } from "@/types/gtfs/shape";

export type Trip = {
  route_id: Route["route_id"];
  service_id: Calendar["service_id"] | CalendarDate["service_id"];
  trip_id: UniqueId;
  trip_headsign?: Text;
  direction_id?: Direction;
  block_id?: Id;
  shape_id?: Shape["shape_id"];
  wheelchair_accessible?: WheelchairAccessible;
  bikes_allowed?: BikesAllowed;
};

export enum Direction {
  Outbound = 0,
  Inbound = 1,
}

export enum WheelchairAccessible {
  Unknown = 0,
  Accessible = 1,
  NotAccessible = 2,
}

export enum BikesAllowed {
  Unknown = 0,
  Allowed = 1,
  NotAllowed = 2,
}
