// GetListOfStopsByRouteNoAndDirection/{routeNo}/{isUpDirection} — one direction of one route.
//
// Superseded by GetRouteStopsByRoute for bulk work (this carries neither StopSequence nor the
// connection flags), but kept because it's what the offline bridge builder uses.
export type TtDirectionStop = {
  __type: string;
  Description: string;
  Latitude: number;
  Longitude: number;
  Name: string; // note: `Name`, where GetRouteStopsByRoute says `StopName`
  StopNo: number;
  SuburbName: string;
  TurnMessage: string | null;
  TurnType: string | null;
};
