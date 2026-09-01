import { DotNetDate, TtDisruptionMessage } from "./common";

// GetNextPredictedArrivalTimeAtStopsForTramNo/{tramNo} — one tram's whole remaining run.
//
// Takes NO trailing boolean; adding one 500s the call.

/** `StopSeq` was null in every row sampled, so ordering comes from the array order or a matched GTFS
 *  pattern — not from this field. */
export type TtPredictedStop = {
  PredictedArrivalDateTime: DotNetDate;
  StopNo: number;
  StopSeq: number | null;
};

/** Only the stops AHEAD of the tram — nothing about where it has been. The list runs to the tram's
 *  actual destination, so its last entry is where the run ENDS, which is what lets a short working be
 *  detected. */
export type TtTramRun = {
  __type: string;
  AtLayover: boolean;
  Available: boolean;
  DisruptionMessage: TtDisruptionMessage | null;
  HasDisruption: boolean;
  HasSpecialEvent: boolean;
  HeadBoardRouteNo: string;
  NextPredictedStopsDetails: TtPredictedStop[];
  RouteNo: string;
  SpecialEventMessage: string | null; // null when the run carries no notice
  Up: boolean; // maps 1:1 to GTFS direction_id (true ↔ 1)
  VehicleNo: number;
};
