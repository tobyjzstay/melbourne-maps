import { LocationType } from "@/types/common";

/**
 * Represents a stop.
 *
 * @see https://gtfs.org/documentation/schedule/reference/#stopstxt
 */
export type Stop = {
  stop_id: string;
  stop_name?: string;
  stop_lat?: number;
  stop_lon?: number;
  stop_url?: URL;
  location_type?: LocationType;
  parent_station?: Stop["stop_id"];
  wheelchair_boarding?: number;
};
