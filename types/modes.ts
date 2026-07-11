// One transport mode, keyed by its GTFS route_type string.
export type ModeInfo = {
  feed: string; // String(RouteType), e.g. "0" for Tram, "400" for Metro Train
  label: string;
  color: string; // network colour (hex)
  routeCount: number; // indicative; real count shown once routes load
};
