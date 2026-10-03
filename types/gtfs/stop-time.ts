import {
  NonNegativeFloat,
  NonNegativeInteger,
  Text,
  Time,
} from "@/types/gtfs/common";
import { GtfsStop } from "@/types/gtfs/stop";
import { Trip } from "@/types/gtfs/trip";

export type StopTime = {
  arrival_time?: Time;
  departure_time?: Time;
  drop_off_type?: DropOffType;
  pickup_type?: PickupType;
  shape_dist_traveled?: NonNegativeFloat;
  stop_headsign?: Text;
  stop_id?: GtfsStop["stop_id"];
  stop_sequence: NonNegativeInteger;
  trip_id: Trip["trip_id"];
};

export enum PickupType {
  Regular = 0,
  NotAvailable = 1,
  MustPhone = 2,
  MustCoordinate = 3,
}

export enum DropOffType {
  Regular = 0,
  NotAvailable = 1,
  MustPhone = 2,
  MustCoordinate = 3,
}
