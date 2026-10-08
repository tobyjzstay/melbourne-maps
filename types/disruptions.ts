// A disruption, flattened to the fields the client needs and keyed on the GTFS ids we already use — so it
// attaches directly to our routes/stops. Built server-side from TWO independent sources, unioned by
// app/api/gtfs/servicealerts/route.ts:
//   - "gtfs-r": GTFS-Realtime Service Alerts (feed.ts), from transit_realtime.Alert entities.
//   - "ptv":    the PTV Timetable API v3 /v3/disruptions endpoint (ptv.ts).
// The two feeds share NO identifier — GTFS-R entity ids are opaque UUIDs, PTV ids are integers — and are
// not even 1:1 (one PTV disruption naming four tram routes arrives as four separate GTFS-R alerts), so
// they are deliberately NOT deduped. Each item carries its `source` instead.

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

// The disruption "type" — GTFS-R Alert.Cause, i.e. WHY it's happening. UNKNOWN_CAUSE collapses to
// undefined (no `cause`). PTV has no "occupation" value: a planned track possession maps to CONSTRUCTION
// ("Planned works") or MAINTENANCE. See causeLabel() for the rider-facing wording.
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

// Which feed an item came from — the two are unioned, not merged (see the note above).
export type DisruptionSource = "gtfs-r" | "ptv";

export type Disruption = {
  /** Active windows in epoch seconds; empty ⇒ currently/always active. */
  activePeriods: { end?: number; start?: number }[];
  /** PTV only: its disruption_type category ("Planned Works", "Cancellation", …), kept verbatim for
   *  display since it is finer-grained than the GTFS effect/cause enums we map it onto. */
  category?: string;
  /** Disruption type / cause (GTFS Alert.Cause), or undefined when unknown. */
  cause?: DisruptionCause;
  /** Longer body (first translation of description_text), when present. */
  description?: string;
  effect: DisruptionEffect;
  /** Short title (first translation of header_text). */
  header: string;
  /** Feed entity id, prefixed with the source ("gtfs-r:<uuid>" / "ptv:<disruption_id>") so the two
   *  sources' id spaces can't collide in the unioned list. Stable per alert. */
  id: string;
  /** PTV only: when PTV first published the article, epoch seconds. The list is ordered newest-first
   *  within its active/upcoming groups, and this is the ordering key. GTFS-R alerts carry no per-alert
   *  timestamp (only the feed header has one), so they fall back to their active window. */
  publishedAt?: number;
  /** Affected GTFS route_ids (from informed_entity). */
  routeIds: string[];
  /** Affected GTFS route_types (mode-wide alerts, e.g. "all trains") — note PTV route_type numbering. */
  routeTypes: number[];
  severity: DisruptionSeverity;
  source: DisruptionSource;
  /** PTV only: its own live/planned flag. Authoritative over `activePeriods` — the API leaves ~10% of
   *  "Current" disruptions with a `to_date` in the past, so the dates alone would drop live items. */
  status?: "Current" | "Planned";
  /** Affected GTFS stop_ids (from informed_entity). */
  stopIds: string[];
  /** More-info link (first translation of url), when present. */
  url?: string;
};

/** @deprecated The endpoint this described is gone — disruptions are a section of /api/sync now. */
export type ServiceAlertsResponse = {
  disruptions: Disruption[];
};
