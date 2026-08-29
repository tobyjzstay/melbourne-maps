// GetRouteStopsByRoute/{routeNo} — BOTH directions of a route in one call (~120 rows), distinguished by
// `UpStop`, with coordinates, sequence AND the connection flags that otherwise cost a GetStopInformation
// call each. 23 of these cover the network's ~1654 stops, so it's the richest endpoint the service has.
//
// Named ...Detail to distinguish it from the slim 4-field camelCase `TtRouteStop` in
// app/api/tramtracker.ts that the offline bridge builder works in.
export type TtRouteStopDetail = {
  __type: string;
  Description: string;
  HasConnectingBuses: boolean;
  HasConnectingTrains: boolean;
  HasConnectingTrams: boolean;
  IsCityStop: boolean;
  IsPlatformStop: boolean;
  Latitude: number;
  Longitude: number;
  StopLength: number; // metres; 0 when unknown
  StopName: string;
  StopNo: number; // the TramTracker id, not a GTFS stop_id
  StopSequence: number; // position along this route, in this direction
  SuburbName: string;
  TurnMessage: string | null;
  TurnType: string | null;
  UpStop: boolean;
};
