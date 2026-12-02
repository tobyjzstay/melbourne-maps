// The stop shape shared by GetStopsByRouteAndDirection.ashx?r={route}&u={isUp} (a route's stops in
// running order) and GetStopInformation.ashx?s={stopNo} (one stop).
//
// Most of it is unpopulated, and which parts depends on the call: the route listing fills StopNo,
// StopName, Description and Suburb (Latitude/Longitude 0, StopID null); the single-stop lookup fills
// StopName, CityDirection and FlagStopNo (StopNo 0).
export type TtAshxStop = {
  /** "towards City" / "away from City", from the single-stop lookup; null in the route listing. */
  CityDirection: string | null;
  /** The stop's own name without its number ("Blyth St"); null in the single-stop lookup. */
  Description: string | null;
  Destination: string | null;
  /** Observed 0.0 throughout: the service states no distance unless asked near a location. */
  DistanceToLocation: number;
  /** The number on the stop flag ("D1"), from the single-stop lookup; null in the route listing. */
  FlagStopNo: string | null;
  /** Observed 0.0 from both calls. Use the offline bridge for coordinates. */
  Latitude: number;
  Longitude: number;
  /** Observed 0 from both callers. */
  RouteNo: number;
  /** Observed null from both callers. */
  StopID: string | null;
  /** The displayed name, numbered ("23 Blyth St"). */
  StopName: string;
  /** 0 from the single-stop lookup, which was asked by it. */
  StopNo: number;
  Suburb: string | null;
};
