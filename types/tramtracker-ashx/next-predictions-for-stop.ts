// GetNextPredictionsForStop.ashx?stopNo={n}&routeNo={r}&isLowFloor={bool} — the board for one stop.
//
// The ws3 equivalent is GetNextPredictedRoutesCollection, and this returns strictly more: `Latitude`,
// `Longitude` and `AVMTimestamp` place the tram itself, which ws3 never did, and `TramClass` and
// `OccupancyLevel` are likewise new. That makes this the only public source of a tram POSITION keyed by
// fleet number outside GTFS-R, which reports about a third of the fleet.
import type { TtAshxDisruptionMessage, TtAshxDotNetDate } from "./common";

/** GTFS-R's occupancy vocabulary, as this service spells it. Every sample so far reads
 *  "NO_DATA_AVAILABLE" — the same nothing the public GTFS-R feed carries (see the occupancy memo). */
export type TtAshxOccupancyLevel = string;

export type TtAshxPrediction = {
  AirConditioned: boolean;
  /** The tram's own position clock, as a LOCAL ISO string with no zone — "2026-09-29T23:35:32.743",
   *  Melbourne time. Not a .NET date, unlike PredictedArrivalDateTime beside it. */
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
  /** Where the tram is, WGS84. Absent from every ws3 response.
   *
   *  ZERO ON A ROW WITH NO TRAM. A board carries scheduled rows the operator has not assigned a tram to
   *  yet, and those arrive as VehicleNo 0 with TramClass "" and 0,0 here — null island, not the Gulf of
   *  Guinea. Test VehicleNo before believing a position. */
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
  /** Fleet number, or 0 on a scheduled row no tram is assigned to yet — see Latitude. */
  VehicleNo: number;
};
