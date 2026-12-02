// GetRouteStopsByRoute/{routeNo}: both directions of a route in one call (~120 rows, split by `UpStop`),
// with coordinates, sequence and the connection flags that otherwise cost a GetStopInformation call
// each. 23 calls cover the network's ~1654 stops. ...Detail tells it from ws3.ts's slim `TtRouteStop`.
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
