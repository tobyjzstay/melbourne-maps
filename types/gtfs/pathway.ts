import type { PositiveInteger, UniqueId } from "@/types/gtfs/common";
import { Stop } from "@/types/gtfs/stop";

export interface Pathway {
  pathway_id: UniqueId;
  from_stop_id: Stop["stop_id"];
  to_stop_id: Stop["stop_id"];
  pathway_mode: PathwayMode;
  is_bidirectional: PathwayDirection;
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
