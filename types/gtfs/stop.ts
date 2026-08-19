import type {
  Latitude,
  Longitude,
  Text,
  UniqueId,
  Url,
} from "@/types/gtfs/common";
import type { Level } from "@/types/gtfs/level";

export type Stop = {
  stop_id: UniqueId;
  stop_name?: Text;
  // GTFS stops.txt stop_code — the passenger-facing stop ID printed on the stop (used for
  // PTV app / SMS lookups). Provided by the bus and coach feeds (Metro Bus, Regional Bus,
  // Regional Coach, SkyBus); absent for train and tram, which have no stop_code.
  stop_code?: Text;
  stop_lat?: Latitude;
  stop_lon?: Longitude;
  stop_url?: Url;
  location_type?: LocationType;
  parent_station?: Stop["stop_id"];
  // GTFS stops.txt platform_code — the platform identifier (e.g. "1", "9"). Populated for Metro
  // rail platforms; blank for many regional platforms (e.g. Southern Cross) in the source feed.
  platform_code?: Text;
  wheelchair_boarding?: WheelchairBoarding;
  level_id?: Level["level_id"];
  feed?: string;
  // Route-type strings (canonical mode per feed folder) that serve this stop.
  // A stop shared by metro + regional rail carries both, so it stays visible
  // while either mode is enabled. Populated server-side in parseRawZip.
  modes?: string[];
  // Tram route stop number, parsed client-side from the "#45"/"#D2" suffix of the GTFS name (the suffix is
  // stripped for display, and the TramTracker name overlay drops it too). Searched only as "#45"/"Stop 45".
  designation?: string;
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
