import type { RouteId } from "@/generated/route-ids";
import type { Disruption } from "@/types/disruptions";
import { transit_realtime } from "gtfs-realtime-bindings";

/**
 * The metadata the app keeps current on a timer, in one request.
 *
 * ONE ENDPOINT, A CURSOR PER SECTION. The alternative — an endpoint each — is what the app did, and
 * it meant re-downloading everything on every tick whether or not it had changed: service alerts
 * alone were 211 KB a minute, 12.7 MB an hour, for data that changes a few times a day.
 *
 * THE CLIENT STATES WHAT IT HAS, and the server answers from that alone. The alternative — the server
 * remembering what it last sent each client — fails exactly where this has to work: a response that
 * never arrives leaves the server believing the client is current, so that data is never sent again,
 * and recovering needs acknowledgements, which is TCP rebuilt one layer up. Here a lost response
 * changes nothing. The next tick asks the identical question and gets the identical answer.
 *
 * VEHICLE POSITIONS ARE NOT HERE. They change on every snapshot, so they would be sent every time and
 * would set the cadence for everything else; they are also about to be narrowed to the modes a client
 * is actually showing, which is a different question from "what is true about the network".
 */
export type SyncSections = {
  /** Disruptions across all modes, from both sources — see buildAlerts. Changes rarely. */
  alerts: Disruption[];
  /** Which routes something is running right now, by the same evidence rules the map's dots use.
   *
   *  Here rather than derived from the vehicle poll because that poll is becoming a FILTERED view —
   *  only the modes a client is drawing — and "is this route running" has to stay answerable for a
   *  route whose mode is switched off. */
  routes: { gtfsr: RouteId[]; tracker: RouteId[] };
  /** What every tram the boards know is running — live, unplaced and remembered alike. Here rather
   *  than on the vehicle record because the search list needs it with the tram mode switched OFF, and
   *  because two of the three states have no position to hang it on. See TramRun. */
  trams: TramRun[];
};

export type SyncSectionName = keyof SyncSections;

/**
 * What TramTracker's boards say one tram is running, stripped to the fields the identity rules read.
 *
 * NOT positions — those are /api/vehicles' business, and a tram with no position (`unplaced`,
 * `remembered`) has none to send. This is the question "what is tram 2055 running", which the search
 * list must answer FOR A MODE THAT IS SWITCHED OFF: that is why it cannot come from /api/vehicles,
 * whose whole contract is that it only sends the slices a client is drawing.
 *
 * The rules that turn these into a destination and a variant letter stay on the client
 * (tramRunIdentity), because their fallback reads the client's own lazily-filled shape details and
 * resolving it here would answer a different question.
 */
export type TramRun = {
  destination?: string;
  /** The last stop time of a STALE run, for `unplaced` only — how out of date the claim is. */
  endedAt?: string | null;
  headBoardRouteNo: string;
  routeId: string | null;
  routeNo: string;
  /** Which of TramTracker's three states this came from. `live` is a current sighting; `unplaced` is a
   *  tram it names but will not place; `remembered` is one the boards have stopped naming. */
  state: "live" | "remembered" | "unplaced";
  up?: boolean | null;
  vehicleNo: string;
};

/** Which routes joined or left since the client's cursor. Both lists, because a route going quiet is
 *  as much of a change as one starting up. */
export type RoutesPatch = {
  gtfsr: { added: RouteId[]; removed: RouteId[] };
  tracker: { added: RouteId[]; removed: RouteId[] };
};

/** What a section can be patched with. A section with no entry here is only ever sent whole. */
export type SyncPatches = {
  routes: RoutesPatch;
};

/**
 * What the client would PREFER, borrowed from GTFS-R's own FeedHeader.incrementality.
 *
 * A preference, not an instruction: the server answers DIFFERENTIAL only when it still holds the state the
 * client's cursor names — it keeps a bounded window — and otherwise sends the section whole. So a
 * client that has been away, or that reconnects to a restarted server, is corrected rather than left
 * applying a patch to something that is not there. Read the incrementality of the ANSWER.
 */
export type SyncIncrementality = transit_realtime.FeedHeader.Incrementality;

/** One section that has moved on. FULL_DATASET replaces what the client holds; DIFFERENTIAL is
 *  applied to it. Discriminated on the enum MEMBER, so narrowing on `incrementality` gives the right
 *  half of the union — that is what makes `patch` unreachable on a full update. */
export type SyncSectionUpdate<K extends SyncSectionName> =
  | {
      data: SyncSections[K];
      incrementality: transit_realtime.FeedHeader.Incrementality.FULL_DATASET;
    }
  | {
      incrementality: transit_realtime.FeedHeader.Incrementality.DIFFERENTIAL;
      patch: K extends keyof SyncPatches ? SyncPatches[K] : never;
    };

/**
 * What GET /api/sync answers with.
 *
 * `since` names every section the server has, always — it is the cursor the client sends back next
 * time. `sections` carries only the ones that moved, so an unchanged poll is the cursors alone.
 *
 * The cursor is the instant the data last CHANGED, not when it was last built: the sources are
 * rebuilt on their own schedules and usually produce the same answer, and a build stamp would make
 * every rebuild look like news.
 */
export type SyncResponse = {
  sections: Partial<{
    [K in SyncSectionName]: SyncSectionUpdate<K>;
  }>;
  since: Record<SyncSectionName, number>;
  /** Server clock, ms — when the BATCH behind this response was built.
   *
   *  Not a cursor, and deliberately beside them rather than among them: the cursors say when each
   *  section's data last CHANGED, which for alerts can be hours ago, while this says how old the
   *  answer is. It is what lets a client ask again exactly when the batch expires (SYNC.batchMs)
   *  instead of guessing with a fixed interval — the same thing the sweep's `positionsAt` does. */
  timestamp: number;
};
