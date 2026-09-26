import type {
  Latitude,
  Longitude,
  Text,
  UniqueId,
  Url,
} from "@/types/gtfs/common";
import type { Level } from "@/types/gtfs/level";

export type Stop = {
  // Tram route stop number, parsed client-side from the "#45"/"#D2" suffix of the GTFS name (the suffix is
  // stripped for display, and the TramTracker name overlay drops it too). Searched only as "#45"/"Stop 45".
  designation?: string;
  feed?: string;
  level_id?: Level["level_id"];
  location_type?: LocationType;
  // Route-type strings (canonical mode per feed folder) that serve this stop.
  // A stop shared by metro + regional rail carries both, so it stays visible
  // while either mode is enabled. Populated server-side in parseRawZip.
  modes?: string[];
  parent_station?: Stop["stop_id"];
  // GTFS stops.txt platform_code — the platform identifier (e.g. "1", "9"). Populated for Metro
  // rail platforms; blank for many regional platforms (e.g. Southern Cross) in the source feed.
  platform_code?: Text;
  // GTFS stops.txt stop_code — the passenger-facing stop ID printed on the stop (used for
  // PTV app / SMS lookups). Provided by the bus and coach feeds (Metro Bus, Regional Bus,
  // Regional Coach, SkyBus); absent for train and tram, which have no stop_code.
  stop_code?: Text;
  stop_id: UniqueId;
  stop_lat?: Latitude;
  stop_lon?: Longitude;
  stop_name?: Text;
  stop_url?: Url;
  // TramTracker's own name for this stop ("St Georges Rd & Miller St"), where it has one — the cleaner
  // "A & B" form, with no "#n"/"n-" clutter. Carried BESIDE stop_name rather than replacing it so the
  // map can show either: TramTracker's normally, GTFS's in debug mode beside the TramTracker overlay.
  tt_name?: string;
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
