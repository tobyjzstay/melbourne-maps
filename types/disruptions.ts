// A disruption, flattened and keyed on our GTFS ids so it attaches directly to routes/stops. Unioned by
// app/api/disruptions/route.ts from "gtfs-r" (GTFS-Realtime Service Alerts, feed.ts) and "ptv" (PTV
// Timetable API /v3/disruptions, ptv.ts). They share no identifier and aren't 1:1 (one PTV disruption
// naming four tram routes arrives as four GTFS-R alerts), so they aren't deduped; each has `source`.

// GTFS-R Alert.Effect, as a readable string (OTHER/UNKNOWN/NO_EFFECT collapsed to "OTHER").
export type DisruptionEffect =
  | "NO_SERVICE"
  | "REDUCED_SERVICE"
  | "SIGNIFICANT_DELAYS"
  | "DETOUR"
  | "ADDITIONAL_SERVICE"
  | "MODIFIED_SERVICE"
  | "STOP_MOVED"
  | "ACCESSIBILITY_ISSUE"
  | "OTHER";

// GTFS-R Alert.SeverityLevel.
export type DisruptionSeverity = "UNKNOWN" | "INFO" | "WARNING" | "SEVERE";

// GTFS-R Alert.Cause: why it's happening; UNKNOWN_CAUSE becomes no `cause`. PTV has no "occupation":
// a planned track possession maps to CONSTRUCTION ("Planned works") or MAINTENANCE. See causeLabel().
export type DisruptionCause =
  | "OTHER_CAUSE"
  | "TECHNICAL_PROBLEM"
  | "STRIKE"
  | "DEMONSTRATION"
  | "ACCIDENT"
  | "HOLIDAY"
  | "WEATHER"
  | "MAINTENANCE"
  | "CONSTRUCTION"
  | "POLICE_ACTIVITY"
  | "MEDICAL_EMERGENCY";

export type DisruptionSource = "gtfs-r" | "ptv";

export type Disruption = {
  /** Active windows in epoch seconds; empty ⇒ currently/always active. */
  activePeriods: { end?: number; start?: number }[];
  /** PTV only: its disruption_type ("Planned Works", "Cancellation", …), verbatim, as it is finer-grained
   *  than the effect/cause enums. */
  category?: string;
  cause?: DisruptionCause;
  /** First translation of description_text. */
  description?: string;
  effect: DisruptionEffect;
  /** First translation of header_text. */
  header: string;
  /** "gtfs-r:<uuid>" / "ptv:<disruption_id>", so the two sources' ids can't collide. Stable per alert. */
  id: string;
  /** PTV only: epoch seconds, the newest-first ordering key within the active/upcoming groups. GTFS-R
   *  alerts carry no per-alert timestamp, so they fall back to their active window. */
  publishedAt?: number;
  /** From informed_entity. */
  routeIds: string[];
  /** Mode-wide alerts (e.g. "all trains"), in PTV route_type numbering. */
  routeTypes: number[];
  severity: DisruptionSeverity;
  source: DisruptionSource;
  /** PTV only. Authoritative over `activePeriods`: the API leaves ~10% of "Current" disruptions with a
   *  `to_date` in the past. */
  status?: "Current" | "Planned";
  /** From informed_entity. */
  stopIds: string[];
  /** First translation of url. */
  url?: string;
};

/** @deprecated The endpoint this described is gone — disruptions are a section of /api/sync now. */
export type ServiceAlertsResponse = {
  disruptions: Disruption[];
};
