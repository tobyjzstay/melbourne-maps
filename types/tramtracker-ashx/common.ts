// Shared shapes across the `.ashx` controllers behind tramtracker.com.au (called by its pid.html page).
//
// A different service from types/tramtracker (the ws3 REST service the mobile apps use): no device token
// or application id, a PascalCase envelope, and fields ws3 never returned, such as a tram's own
// coordinates and AVM timestamp. Typed separately because the two drift independently. Field names,
// casing and nullability mirror the upstream JSON, derived by sampling the live service (29 Sep 2026).

/** Epoch-milliseconds .NET date, e.g. "/Date(1790688958351+1000)/". Parse with parseDotNetDate. Not
 *  imported from the ws3 types so the two sets stay independent. */
export type TtAshxDotNetDate = string;

/** The envelope most controllers return. No server clock: compute "minutes away" against our own. */
export type TtAshxEnvelope<T> = {
  HasError: boolean;
  ResponseObject: T;
  ResponseString: string | null;
};

/** GetNextPredictionsForStop alone answers in ws3's lowercase envelope (TtEnvelope), re-declared here.
 *  `validateInputs` has not been seen non-null. */
export type TtAshxPredictionsEnvelope<T> = {
  errorMessage: string | null;
  hasError: boolean;
  hasResponse: boolean;
  responseObject: T;
  timeRequested: TtAshxDotNetDate;
  timeResponded: TtAshxDotNetDate;
  validateInputs: unknown;
  webMethodCalled: string;
};

/** Rider-facing disruption text attached to a prediction. `MessageCount` is usually 0. */
export type TtAshxDisruptionMessage = {
  DisplayType: string; // observed: "Text"
  MessageCount: number;
  Messages: string[];
};
