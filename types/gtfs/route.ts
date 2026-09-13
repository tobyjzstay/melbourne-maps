import { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import type { Agency } from "@/types/gtfs/agency";
import type { Color, Text } from "@/types/gtfs/common";

export type Route = {
  agency_id?: Agency["agency_id"];
  // Synthetic mode key assigned server-side per feed folder. Matches the `feed`
  // field in MODES so routes from the same folder group together even when their
  // route_type is shared with another mode (e.g. SkyBus vs metropolitan buses).
  feed?: Feed;
  route_color: Color;
  route_id: RouteId;
  route_long_name?: Text;
  route_short_name?: Text;
  route_text_color: Color;
  route_type: RouteType;
};

export enum RouteType {
  Tram = 0,
  Rail = 2,
  Bus = 3,
  LongDistanceRail = 102,
  RegionalCoach = 204,
  UrbanRail = 400,
  RegionalBus = 701,
  // Rail replacement buses (GTFS extended "Rail Replacement Bus Service"). The source feed tags these as
  // UrbanRail (400, same as metro trains); ingest retags them so a bus is typed as a bus. They still group
  // under the Metro Train mode (mode grouping is by the folder-derived `feed`, not route_type).
  ReplacementBus = 714,
}
