import { RouteType } from "./gtfs";

export const Feed = {
  Tram: `${RouteType.Tram}`,
  Train: `${RouteType.UrbanRail}`,
  RegionalTrain: `${RouteType.Rail}`,
  Bus: `${RouteType.Bus}`,
  RegionalBus: `${RouteType.RegionalBus}`,
  ReplacementBus: `${RouteType.ReplacementBus}`,
  Coach: `${RouteType.RegionalCoach}`,
  SkyBus: "skybus",
  Interstate: `${RouteType.LongDistanceRail}`,
  SRL: "srl",
  MAR: "mar",
} as const;

export type Feed = (typeof Feed)[keyof typeof Feed];
