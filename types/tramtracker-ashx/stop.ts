// The stop shape shared by GetStopsByRouteAndDirection.ashx?r={route}&u={isUp} (a route's stops in
// running order) and GetStopInformation.ashx?s={stopNo} (one stop).
//
// MOST OF IT IS UNPOPULATED, and which parts depends on the caller: the route listing fills StopNo,
// StopName, Description and Suburb but returns Latitude/Longitude as 0 and StopID as null, while the
// single-stop lookup fills StopName, CityDirection and FlagStopNo and returns StopNo as 0. Typed as it
// arrives rather than as it reads — a caller has to know which fields its own call answers.
export type TtAshxStop = {
  /** "towards City" / "away from City", from the single-stop lookup; null in the route listing. */
  CityDirection: string | null;
  /** The stop's own name without its number ("Blyth St"); null in the single-stop lookup. */
  Description: string | null;
  Destination: string | null;
  /** Observed 0.0 throughout — the service states no distance unless asked near a location. */
  DistanceToLocation: number;
  /** The number on the stop flag ("D1"), from the single-stop lookup; null in the route listing. */
  FlagStopNo: string | null;
  /** Observed 0.0 from both callers: neither places the stop. Use the offline bridge for coordinates. */
  Latitude: number;
  Longitude: number;
  /** Observed 0 from both callers. */
  RouteNo: number;
  /** Observed null from both callers. */
  StopID: string | null;
  /** The displayed name, numbered ("23 Blyth St"). */
  StopName: string;
  /** TramTracker's own stop number — 0 from the single-stop lookup, which was asked by it. */
  StopNo: number;
  Suburb: string | null;
};
