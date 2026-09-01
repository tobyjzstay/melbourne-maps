import { TtDisruptionMessage } from "./common";
import { DotNetDate } from "./common";

// GetNextPredictedRoutesCollection/{stopNo}/{routeNo}/{lowFloor} — a stop's departure board, and the
// ONLY endpoint that reports which physical tram is coming. That makes it the only way to enumerate
// what's running without GTFS-R. `routeNo` 0 means all routes; `lowFloor` true restricts to low-floor
// trams.
//
// `VehicleNo` is 0 or -1 on a scheduled-only row with no tram assigned yet. `TripID` was 0 in every row
// sampled, so it can't be used to join to a trip.
export type TtNextPredictedRoute = {
  __type: string;
  AirConditioned: boolean;
  Destination: string;
  DisplayAC: boolean;
  DisruptionMessage: TtDisruptionMessage | null;
  HasDisruption: boolean;
  HasSpecialEvent: boolean;
  HeadBoardRouteNo: string; // carries the variant suffix ("3a"), unlike RouteNo
  InternalRouteNo: number;
  IsLowFloorTram: boolean;
  IsTTAvailable: boolean;
  PredictedArrivalDateTime: DotNetDate;
  RouteNo: string;
  SpecialEventMessage: string | null; // null when the departure carries no notice
  TripID: number;
  VehicleNo: number;
};
