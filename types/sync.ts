import type { RouteId } from "@/generated/route-ids";
import type { Status } from "@/app/lib/status";

/**
 * The metadata the app keeps current on a timer, in one request. Stateless: every request gets the
 * whole answer (~5.6 KB) and the server remembers nothing about who asked, so there are no cursors to
 * hold against a restarted server.
 *
 * Every section is a summary, never a payload, which is what makes sending it whole affordable: the
 * disruption text (211 KB) is /api/disruptions' answer, fetched when a panel opens. Vehicle positions
 * aren't here: they change every snapshot and are narrowed to the modes a client shows.
 */
export type SyncSections = {
  /** Route ids with an active disruption now: the filter-row badge and the selected line's hatching.
   *  Active, not "has an entry": PTV lists planned works against ~200 routes, most car-park closures
   *  months out. Uses the panel's isDisruptionActive, so a row and its banner can't disagree. */
  disruptions: RouteId[];
  /**
   * Route ids bucketed by the Status their dot should show: { "0": [...LIVE], "1": [...RUNNING],
   * "3": [...UNSCHEDULED] }, keyed by the numeric enum value; see Status on why its order is fixed.
   *
   * Decided by the same routeScheduleStatus the filter row calls, so the two can't disagree.
   * SCHEDULED (2) is omitted: it's most of 1,110 routes (~16 KB) and the client derives it from the
   * schedules it holds, so a route in no bucket falls back to the timetable.
   *
   * Not derived from the vehicle poll because that poll is filtered to the modes a client draws; the
   * client takes the stronger of the two per route (bestStatus).
   */
  routes: Partial<Record<Status, RouteId[]>>;
};

export type SyncSectionName = keyof SyncSections;

/**
 * Per-shape evidence for the routes a client has open, for the per-variant dots.
 *
 * Not a Status: variantStatus ORs the evidence and schedules across a variant's merged shapes before
 * deciding once, which differs from picking the strongest per-shape answer (vehicle on one shape plus
 * a running pattern on another is LIVE, while bestStatus over the two is UNSCHEDULED). So the server
 * sends which shapes have something on them and the client combines.
 *
 * Request-scoped, so not a section: absent from a response that named no `routes`.
 */
export type SyncShapes = {
  gtfsr: string[];
  tracker: string[];
  unplaced: string[];
};

/** What GET /api/sync answers with: every section, whole, every time, spread in, not nested. */
export type SyncResponse = SyncSections & {
  shapes?: SyncShapes;
  /** Server clock, ms, when the batch behind this response was built, so a client can ask again
   *  exactly when the batch expires (SYNC.batchMs), like the sweep's `positionsAt`. */
  timestamp: number;
};
