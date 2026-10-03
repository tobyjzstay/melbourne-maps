import type {
  Latitude,
  Longitude,
  Text,
  UniqueId,
  Url,
} from "@/types/gtfs/common";
import type { Level } from "@/types/gtfs/level";

export type GtfsStop = {
  level_id?: Level["level_id"];
  location_type?: LocationType;
  parent_station?: GtfsStop["stop_id"];
  platform_code?: Text;
  stop_code?: Text;
  stop_id: UniqueId;
  stop_lat?: Latitude;
  stop_lon?: Longitude;
  stop_name?: Text;
  stop_url?: Url;
  wheelchair_boarding?: WheelchairBoarding;
};

export enum LocationType {
  Stop = 0,
  Station = 1,
  EntranceExit = 2,
  GenericNode = 3,
  BoardingArea = 4,
}

export enum WheelchairBoarding {
  Unknown = 0,
  Accessible = 1,
  NotAccessible = 2,
}
