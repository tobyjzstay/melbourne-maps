import { RouteId } from "@/generated/route-ids";
import { Feed } from "@/types/feed";
import type { Agency } from "@/types/gtfs/agency";
import type { Color, Text } from "@/types/gtfs/common";

export type Route = {
  agency_id?: Agency["agency_id"];
  // Synthetic mode key assigned server-side per feed folder, so routes from one folder group together even
  // when their route_type is shared with another mode (e.g. SkyBus vs metropolitan buses).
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
  // The source feed tags rail replacement buses as UrbanRail (400, like metro trains); ingest retags them.
  // They still group under Metro Train, since mode grouping is by `feed`, not route_type.
  ReplacementBus = 714,
}
