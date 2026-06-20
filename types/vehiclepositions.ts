import {
  Incrementality,
  OccupancyStatus,
  ScheduleRelationship,
} from "@/types/common";
import { Route } from "./routes";
import { Trip } from "./trips";

/**
 * The decoded GTFS-Realtime vehicle positions feed, normalised to JSON.
 *
 * @see https://gtfs.org/documentation/realtime/reference/#message-vehicleposition
 */
export type VehiclePositions = {
  entity: FeedEntity[];
  header: FeedHeader;
};

type FeedHeader = {
  gtfs_realtime_version: string;
  incrementality?: Incrementality;
  timestamp: number;
};

export type FeedEntity = {
  id: string;
  vehicle: VehiclePosition;
};

export type VehiclePosition = {
  trip?: TripDescriptor;
  vehicle?: {
    id: string;
  };
  position?: Position;
  occupancy_status?: OccupancyStatus;
  timestamp: number;
};

export type TripDescriptor = {
  trip_id?: Trip["trip_id"];
  route_id?: Route["route_id"];
  direction_id?: Trip["direction_id"];
  start_time?: string;
  start_date?: string;
  schedule_relationship?: ScheduleRelationship;
};

export type Position = {
  latitude: number;
  longitude: number;
  bearing?: number;
};
