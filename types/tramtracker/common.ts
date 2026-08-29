// Shared shapes across the TramTracker (Yarra Trams) REST service.
//
// Field names, casing and nullability throughout types/tramtracker mirror the upstream JSON exactly —
// including its quirks (a `RouteNo` string next to a numeric `HeadBoardRouteNo`, the `__type`
// discriminator, a misspelt `HeadboardRouteNo` in the updates feed) — so a response can be typed without
// a translation step and drift upstream shows up as a type error rather than a silent undefined.
//
// There is no upstream schema or documentation: every type here was derived by sampling the live
// service, and a field is nullable only where a real response showed it so. `pnpm check:tramtracker-types`
// re-checks them against the wire.

/** Epoch-milliseconds .NET date, e.g. "/Date(1788010758000+1000)/". Parse with parseDotNetDate. */
export type DotNetDate = string;

/** The envelope every REST call returns. `timeRequested`/`timeResponded` are the SERVER's clock, which
 *  is what predictions are relative to — prefer them over Date.now() when computing "minutes away", so
 *  client clock skew doesn't leak into the estimate. */
export type TtEnvelope<T> = {
  errorMessage: string | null;
  hasError: boolean;
  hasResponse: boolean;
  responseObject: T;
  timeRequested: DotNetDate;
  timeResponded: DotNetDate;
  webMethodCalled: string;
};

/** Rider-facing disruption text attached to a departure or run. `MessageCount` is 0 far more often
 *  than not. */
export type TtDisruptionMessage = {
  DisplayType: string; // observed: "Text"
  MessageCount: number;
  Messages: string[];
};
