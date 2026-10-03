import type { PositiveInteger, UniqueId } from "@/types/gtfs/common";
import { GtfsStop } from "@/types/gtfs/stop";

export interface Pathway {
  from_stop_id: GtfsStop["stop_id"];
  is_bidirectional: PathwayDirection;
  pathway_id: UniqueId;
  pathway_mode: PathwayMode;
  to_stop_id: GtfsStop["stop_id"];
  traversal_time?: PositiveInteger;
}

export enum PathwayMode {
  Walkway = 1,
  Stairs = 2,
  MovingSidewalk = 3,
  Escalator = 4,
  Elevator = 5,
  FareGate = 6,
  ExitGate = 7,
}

export enum PathwayDirection {
  Unidirectional = 0,
  Bidirectional = 1,
}
