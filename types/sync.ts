import type { RouteId } from "@/generated/route-ids";
import type { Status } from "@/app/lib/status";

/**
 * The metadata the app keeps current on a timer, in one request.
 *
 * ONE ENDPOINT, ONE WHOLE ANSWER. Every request gets the complete picture; the server remembers
 * nothing about who asked and the client sends nothing about what it holds.
 *
 * STATELESS BY CHOICE, and it costs something: a quiet poll used to be ~100 bytes and is now the full
 * payload, around 5.6 KB. What that buys is a protocol with no shared state to get wrong — no
 * cursors a client can hold against a restarted server, no window of past states, no "already
 * current" path that is only exercised when nothing is happening. The whole answer is small enough to
 * send: it is lists of route ids.
 *
 * EVERY SECTION IS A SUMMARY, never a payload. That is what makes sending it whole affordable, and it
 * is the thing this endpoint got wrong twice:
 *
 *  · THE DISRUPTION TEXT. 211 KB of it, polled by every client forever, to render a banner on the one
 *    route someone had open. Now `disruptions` says WHICH routes have something to say and
 *    /api/disruptions is asked for the text when a panel actually opens.
 *  · DIFFERENTIAL UPDATES, then per-section cursors. A patch shape, a window of past states, and an
 *    incrementality negotiation — machinery whose entire purpose was to avoid resending a payload
 *    that should not have been on this endpoint at all. With the text gone, the thing being
 *    economised was already a few KB.
 *
 * VEHICLE POSITIONS ARE NOT HERE. They change on every snapshot, so they would be sent every time and
 * would set the cadence for everything else; they are also narrowed to the modes a client is showing,
 * which is a different question from "what is true about the network".
 */
export type SyncSections = {
  /** Route ids with an ACTIVE disruption right now — what lights the badge on a filter row and
   *  hatches a selected line. The ROUTES, not the alerts: the text is /api/disruptions' answer.
   *
   *  ACTIVE, not "has an entry": the PTV source lists planned works against ~200 routes, most of them
   *  car-park closures months out, and counting those marked almost every route in the app. The
   *  server applies the same isDisruptionActive the panel does, so a row and the banner it opens
   *  cannot disagree. */
  disruptions: RouteId[];
  /**
   * THE DOTS THEMSELVES — route ids bucketed by the Status each one should show.
   *
   *   { "0": [...LIVE], "1": [...RUNNING], "3": [...UNSCHEDULED] }
   *
   * Keyed by the enum's numeric value, so a bucket is two bytes on the wire and the client does no
   * mapping: it reads a Status straight out. Status is the contract here — see the note on the enum
   * about why its member order cannot be rearranged.
   *
   * THE SERVER DECIDES, through the same routeScheduleStatus the filter row calls, over the same
   * evidence rules the map's markers use (evidenceOf) and the same timetable summaries the client
   * holds (getRouteSchedules). One function, one answer, two callers — a dot from here cannot
   * disagree with a dot the client derived.
   *
   * SCHEDULED (2) IS DELIBERATELY ABSENT. It is the no-evidence case — "the timetable says it runs
   * and nothing is reporting" — which is most of 1,110 routes, and the client already holds the
   * schedules that produce it. Sending it would be ~16 KB of something the client can answer itself.
   * A route absent from every bucket here is a route to fall back to the timetable for.
   *
   * Here rather than derived from the vehicle poll alone because that poll is a FILTERED view — only
   * the modes a client is drawing — and "is this route running" has to stay answerable for a route
   * whose mode is switched off. The client takes the stronger of the two per route (bestStatus): the
   * poll is fresher for a mode it is already drawing, and this answers for the rest.
   */
  routes: Partial<Record<Status, RouteId[]>>;
};

export type SyncSectionName = keyof SyncSections;

/**
 * What GET /api/sync answers with.
 *
/**
 * Per-SHAPE evidence for the routes a client has open, which is what the per-variant dots need.
 *
 * NOT a Status, deliberately. A variant is several shapes merged by geometry (buildVariants, which is
 * the client's own), and variantStatus ORs the evidence across them and ORs their schedules before
 * deciding ONCE. Deciding per shape and picking the strongest afterwards is a different answer: a
 * variant with the vehicle on one shape (UNSCHEDULED on its own) and a running pattern on another
 * (SCHEDULED on its own) is LIVE, while bestStatus over those two is UNSCHEDULED. So the server sends
 * what it alone knows — which shapes have something on them — and the client combines.
 *
 * REQUEST-SCOPED, so it is not a section: it answers the `routes` the caller named, and is absent
 * from a response that named none.
 */
export type SyncShapes = {
  gtfsr: string[];
  tracker: string[];
  unplaced: string[];
};

/**
 * What GET /api/sync answers with: every section, whole, every time.
 *
 * The sections are spread in rather than nested under a `sections` key — with nothing ever partial
 * there is no subset to distinguish from the envelope.
 */
export type SyncResponse = SyncSections & {
  /** Present only when the request named `routes` — see SyncShapes. */
  shapes?: SyncShapes;
  /** Server clock, ms — when the batch behind this response was built. Not part of the answer: it is
   *  how OLD the answer is, which is what lets a client ask again exactly when the batch expires
   *  (SYNC.batchMs) instead of guessing with a fixed interval — the same thing the sweep's
   *  `positionsAt` does. */
  timestamp: number;
};
