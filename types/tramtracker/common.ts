// Shared shapes across the TramTracker (Yarra Trams) ws3 REST service.
//
// Field names, casing and nullability mirror the upstream JSON exactly, quirks included (the `__type`
// discriminator, a misspelt `HeadboardRouteNo` in the updates feed), so upstream drift shows up as a type
// error. There is no upstream schema: every type was derived by sampling the live service, and a field is
// nullable only where a real response showed it so. `pnpm check:tramtracker-types` re-checks them.

/** Epoch-milliseconds .NET date, e.g. "/Date(1788010758000+1000)/". Parse with parseDotNetDate. */
export type DotNetDate = string;

/** `timeRequested`/`timeResponded` are the server's clock, which predictions are relative to: prefer them
 *  over Date.now() for "minutes away", so client clock skew doesn't leak into the estimate. */
export type TtEnvelope<T> = {
  errorMessage: string | null;
  hasError: boolean;
  hasResponse: boolean;
  responseObject: T;
  timeRequested: DotNetDate;
  timeResponded: DotNetDate;
  webMethodCalled: string;
};

/** Rider-facing disruption text attached to a departure or run. `MessageCount` is usually 0. */
export type TtDisruptionMessage = {
  DisplayType: string; // observed: "Text"
  MessageCount: number;
  Messages: string[];
};
