import {
  NonNegativeFloat,
  NonNegativeInteger,
  Text,
  Time,
} from "@/types/gtfs/common";
import { Stop } from "@/types/gtfs/stop";
import { Trip } from "@/types/gtfs/trip";

export type StopTime = {
  trip_id: Trip["trip_id"];
  arrival_time?: Time;
  departure_time?: Time;
  stop_id?: Stop["stop_id"];
  stop_sequence: NonNegativeInteger;
  stop_headsign?: Text;
  pickup_type?: PickupType;
  drop_off_type?: DropOffType;
  shape_dist_traveled?: NonNegativeFloat;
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
