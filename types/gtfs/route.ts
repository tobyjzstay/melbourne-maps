import { RouteId } from "@/generated/route-ids";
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
