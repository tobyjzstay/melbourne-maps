// Raw wire types for the TramTracker REST service, one file per web method (see ./common for the
// envelope and the sampling caveat), plus ./stop-info — the app-facing view assembled from them.
export * from "./common";
export * from "./destinations-for-all-routes";
export * from "./destinations-for-route";
export * from "./device-token";
export * from "./list-of-stops-by-route-no-and-direction";
export * from "./main-routes-for-stop";
export * from "./next-predicted-arrival-time-at-stops-for-tram-no";
export * from "./next-predicted-routes-collection";
export * from "./platform-stops-by-route-and-direction";
export * from "./route-stops-by-route";
export * from "./route-summaries";
export * from "./stop-info";
export * from "./stop-information";
export * from "./stops-and-routes-updates-since";
export * from "./unmapped-stop";
