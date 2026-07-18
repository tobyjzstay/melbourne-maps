import type { Latitude, Longitude, Text, UniqueId, Url } from "@/types/gtfs/common";
import type { Level } from "@/types/gtfs/level";

export type Stop = {
  stop_id: UniqueId;
  stop_name?: Text;
  stop_lat?: Latitude;
  stop_lon?: Longitude;
  stop_url?: Url;
  location_type?: LocationType;
  parent_station?: Stop["stop_id"];
  wheelchair_boarding?: WheelchairBoarding;
  level_id?: Level["level_id"];
  feed?: string;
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
