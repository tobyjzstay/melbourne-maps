import { RouteType } from "@/app/util";

/**
 * Represents a transit route.
 *
 * @see https://gtfs.org/documentation/schedule/reference/#routestxt
 */
export type Route = {
  route_id: string;
  agency_id?: string;
  route_short_name?: string;
  route_long_name?: string;
  route_type: RouteType;
  route_color: string;
  route_text_color: string;
  /** PTV GTFS feed/mode folder the route came from ("3" = tram). Server-set. */
  feed?: string;
};
