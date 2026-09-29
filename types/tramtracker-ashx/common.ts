// Shared shapes across the TramTracker web client's own backend — the `.ashx` controllers behind
// tramtracker.com.au, as called by its pid.html page (see js/dataService.js there).
//
// A DIFFERENT SERVICE from types/tramtracker, which types the `ws3` REST service the mobile apps use.
// Same operator and much the same data, but not the same API: these take no device token and no
// application id, their envelope is PascalCase, and their rows carry fields ws3 never returned — a
// tram's own coordinates and AVM timestamp among them. The two are typed separately rather than
// merged because they drift independently, and a field present in one says nothing about the other.
//
// Field names, casing and nullability mirror the upstream JSON exactly, as in the ws3 types. There is
// no schema or documentation: every type here was derived by sampling the live service (29 Sep 2026),
// and a field is nullable only where a real response showed it so.

/** Epoch-milliseconds .NET date, e.g. "/Date(1790688958351+1000)/". Parse with parseDotNetDate.
 *  Declared here rather than imported from the ws3 types so the two sets stay independent. */
export type TtAshxDotNetDate = string;

/** The envelope most controllers return. PascalCase, and much thinner than ws3's: no server clock, so
 *  "minutes away" has to be computed against our own — unlike ws3, where timeRequested is preferred. */
export type TtAshxEnvelope<T> = {
  HasError: boolean;
  ResponseObject: T;
  ResponseString: string | null;
};

/** ...except GetNextPredictionsForStop, which answers in the ws3 service's lowercase envelope instead.
 *  Same field names as TtEnvelope in types/tramtracker, re-declared here for the same reason as above.
 *  `validateInputs` appears only on this one and has not been seen non-null. */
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

/** Rider-facing disruption text attached to a prediction. `MessageCount` is 0 far more often than not. */
export type TtAshxDisruptionMessage = {
  DisplayType: string; // observed: "Text"
  MessageCount: number;
  Messages: string[];
};
