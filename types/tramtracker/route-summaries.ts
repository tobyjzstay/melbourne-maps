import { DotNetDate } from "./common";

// GetRouteSummaries — the whole route directory in one call (23 rows), including each route's colour
// and both terminus names. `AlphaNumericRouteNo` and `VariantDestination` were null on every route
// sampled.
export type TtRouteSummary = {
  __type: string;
  AlphaNumericRouteNo: string | null;
  Description: string; // "Melbourne Uni - Kew (Via St Kilda Beach)"
  DownDestination: string;
  HeadBoardRouteNo: number;
  InternalRouteNo: number;
  IsMainRoute: boolean; // false for variants like 3a / 78
  LastModified: DotNetDate;
  MainRouteNo: string; // the parent route of a variant
  RouteColour: string; // a NAME ("yellow", "teal"), not a hex value
  RouteNo: string;
  UpDestination: string;
  VariantDestination: string | null;
};
