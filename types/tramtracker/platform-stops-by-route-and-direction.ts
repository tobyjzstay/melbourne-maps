// GetPlatformStopsByRouteAndDirection/{routeNo}/{isUpDirection} — only the platform (level-access)
// stops of a route-direction. `FlagStopNo` is the number printed on the physical stop flag, which is
// what riders read; distinct from the internal `StopNo`.
export type TtPlatformStop = {
  __type: string;
  Description: string;
  FlagStopNo: string;
  StopName: string;
  StopNo: number;
  StopSequence: number;
};
