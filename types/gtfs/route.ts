import { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import type { Agency } from "@/types/gtfs/agency";
import type { Color, Text } from "@/types/gtfs/common";

export type Route = {
  route_id: RouteId;
  agency_id?: Agency["agency_id"];
  route_short_name?: Text;
  route_long_name?: Text;
  route_type: RouteType;
  route_color: Color;
  route_text_color: Color;
  // Synthetic mode key assigned server-side per feed folder. Matches the `feed`
  // field in MODES so routes from the same folder group together even when their
  // route_type is shared with another mode (e.g. SkyBus vs metropolitan buses).
  feed?: Feed;
};

export enum RouteType {
  Tram = 0,
  Rail = 2,
  Bus = 3,
  LongDistanceRail = 102,
  RegionalCoach = 204,
  UrbanRail = 400,
  RegionalBus = 701,
}
