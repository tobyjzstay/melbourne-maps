import { NonNegativeInteger } from "@/types/common";
import { Route } from "@/types/route";
import { Stop } from "@/types/stop";
import { Trip } from "@/types/trip";

export type Transfer = {
  from_stop_id?: Stop["stop_id"];
  to_stop_id?: Stop["stop_id"];
  from_route_id?: Route["route_id"];
  to_route_id?: Route["route_id"];
  from_trip_id?: Trip["trip_id"];
  to_trip_id?: Trip["trip_id"];
  transfer_type: TransferType;
  min_transfer_time?: NonNegativeInteger;
};

export enum TransferType {
  Recommended = 0,
  Timed = 1,
  MinimumTime = 2,
  NotPossible = 3,
  InSeatTransfer = 4,
  NoInSeatTransfer = 5,
}
