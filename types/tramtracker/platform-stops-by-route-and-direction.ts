// GetPlatformStopsByRouteAndDirection/{routeNo}/{isUpDirection}: only the platform (level-access)
// stops of a route-direction. `FlagStopNo` is the number on the physical flag, not `StopNo`.
export type TtPlatformStop = {
  __type: string;
  Description: string;
  FlagStopNo: string;
  StopName: string;
  StopNo: number;
  StopSequence: number;
};
