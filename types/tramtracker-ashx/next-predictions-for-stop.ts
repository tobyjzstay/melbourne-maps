// GetNextPredictionsForStop.ashx?stopNo={n}&routeNo={r}&isLowFloor={bool}: the board for one stop.
// Strictly more than ws3's GetNextPredictedRoutesCollection: `Latitude`, `Longitude` and `AVMTimestamp`
// place the tram itself, the only public fleet-numbered position outside GTFS-R (which reports about a
// third of the fleet).
import type { TtAshxDisruptionMessage, TtAshxDotNetDate } from "./common";

/** GTFS-R's occupancy vocabulary. Every sample so far reads "NO_DATA_AVAILABLE". */
export type TtAshxOccupancyLevel = string;

export type TtAshxPrediction = {
  AirConditioned: boolean;
  /** A local ISO string with no zone, Melbourne time ("2026-09-29T23:35:32.743"). Not a .NET date. */
  AVMTimestamp: string;
  Destination: string;
  DisplayAC: boolean;
  DisruptionMessage: TtAshxDisruptionMessage;
  HasDisruption: boolean;
  HasPlannedOccupation: boolean;
  HasSpecialEvent: boolean;
  /** The displayed route number, carrying the variant suffix ("3a"); RouteNo is the bare base. */
  HeadBoardRouteNo: string;
  InternalRouteNo: number;
  IsLowFloorTram: boolean;
  IsTTAvailable: boolean;
  /** WGS84. 0,0 on a scheduled row with no tram assigned yet (VehicleNo 0, TramClass ""), so test
   *  VehicleNo before believing a position. */
  Latitude: number;
  Longitude: number;
  OccupancyLevel: TtAshxOccupancyLevel;
  PlannedOccupationMessage: string;
  PredictedArrivalDateTime: TtAshxDotNetDate;
  RouteNo: string;
  SpecialEventMessage: string;
  /** Fleet class, e.g. "E", "B2", "Z3". ws3 stated this nowhere. */
  TramClass: string;
  /** Observed 0 on every row: this service names no trip. */
  TripID: number;
  /** Fleet number, or 0 on a scheduled row no tram is assigned to yet. */
  VehicleNo: number;
};
