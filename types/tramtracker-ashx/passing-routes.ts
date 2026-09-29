// GetPassingRoutes.ashx?s={stopNo} — which routes serve a stop. The ws3 equivalent is
// GetMainRoutesForStop, which returns the same one-field rows under a `__type` discriminator.
export type TtAshxPassingRoute = {
  RouteNo: string;
};
