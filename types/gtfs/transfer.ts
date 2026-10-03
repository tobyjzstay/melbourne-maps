import { NonNegativeInteger } from "@/types/gtfs/common";
import { Route } from "@/types/gtfs/route";
import { GtfsStop } from "@/types/gtfs/stop";
import { Trip } from "@/types/gtfs/trip";

export type Transfer = {
  from_route_id?: Route["route_id"];
  from_stop_id?: GtfsStop["stop_id"];
  from_trip_id?: Trip["trip_id"];
  min_transfer_time?: NonNegativeInteger;
  to_route_id?: Route["route_id"];
  to_stop_id?: GtfsStop["stop_id"];
  to_trip_id?: Trip["trip_id"];
  transfer_type: TransferType;
};

export enum TransferType {
  Recommended = 0,
  Timed = 1,
  MinimumTime = 2,
  NotPossible = 3,
  InSeatTransfer = 4,
  NoInSeatTransfer = 5,
}
