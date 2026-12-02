import { DotNetDate } from "./common";

// GetStopsAndRoutesUpdatesSince/{since}: a change feed for the static directory, so cached stop/route
// blobs refresh only when something moved. `since` is ISO yyyy-mm-dd. `HeadboardRouteNo` is misspelt
// (lower-case b), unlike every other endpoint's `HeadBoardRouteNo`.
export type TtRouteChange = {
  Action: string; // observed: "UPDATE"
  Colour: string;
  HeadboardRouteNo: string;
  ID: number;
  IsMainRoute: boolean;
  RouteNo: string;
};

export type TtStopChange = {
  Action: string;
  ID: number;
  StopNo: number;
};

export type TtUpdatesSince = {
  __type: string;
  RouteChanges: TtRouteChange[];
  ServerTime: { ServerTime: DotNetDate }[];
  StopChanges: TtStopChange[];
};
