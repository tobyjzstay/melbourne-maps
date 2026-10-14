import type { RouteId } from "@/generated/route-ids";
import type { SyncSectionName, SyncSections, SyncShapes } from "@/types/sync";
import { getServiceAlerts } from "@/app/api/gtfs/servicealerts/feed";
import { getPtvDisruptions } from "@/app/api/gtfs/servicealerts/ptv";
import { vehicleSnapshot } from "@/app/api/vehicles/snapshot";
import { getAppRoutes, getRouteSchedules } from "@/app/api/util";
import { SYNC, VEHICLES } from "@/app/constants";
import { isDisruptionActive } from "@/app/lib/disruptions";
import { routeScheduleStatus } from "@/app/filters/status";
import { evidenceOf, shapeEvidence } from "@/app/lib/live-evidence";
import { Status } from "@/app/lib/status";

/**
 * The sections /api/sync can serve, and how to build each.
 *
 * A section is a question whose answer the whole app keeps current. Adding one is adding an entry to
 * BUILDERS: the handler never names them, so nothing else has to change.
 *
 * Every source behind these already has a SERVER-SIDE poller with its own cadence, so building a
 * section is a read of the server's own cached state. Nothing here waits on an upstream, which is
 * what makes bundling safe rather than a way for one slow API to stall the rest.
 */

/** Which routes have something worth saying about them right now.
 *
 *  Both sources: the GTFS-R Service Alerts feed (tram and metro only — the bus and V/Line feeds 403
 *  for our key) and the PTV Timetable API, which covers every mode. Unioned, not deduped: they share
 *  no identifier and are not one-to-one.
 *
 *  JUST THE ROUTE IDS. The text is /api/disruptions' job, asked for when a panel opens — this section
 *  used to carry the whole 211 KB of it on everyone's poll to render a banner on one route.
 *
 *  Mode-wide alerts ("all trains", which name a route_type and no route_id) light nothing here, which
 *  is what they already did: every consumer looked them up by route id, and the by-route_type index
 *  the old client built had no readers at all.
 */
async function buildDisruptions(): Promise<SyncSections["disruptions"]> {
  const [alerts, ptv] = await Promise.all([
    getServiceAlerts(),
    getPtvDisruptions(),
  ]);
  const known = new Set(getAppRoutes().map((route) => String(route.id)));
  const nowSeconds = Math.floor(Date.now() / 1000);
  const disruptions = new Set<string>();
  for (const disruption of [...alerts, ...ptv]) {
    // ACTIVE only — see SyncSections.disruptions. Planned works are the majority of the PTV source and
    // marking their routes lit almost the whole app.
    if (!isDisruptionActive(disruption, nowSeconds)) continue;
    for (const routeId of disruption.routeIds)
      if (known.has(routeId)) disruptions.add(routeId);
  }
  // Sorted for legibility and so two builds of the same answer are byte-identical.
  return [...disruptions].sort() as RouteId[];
}

/**
 * THE STATUS DOT FOR EVERY ROUTE IN THE APP, bucketed by Status.
 *
 * All four buckets, SCHEDULED included: the whole computation is here, and a client renders what it is
 * told. It used to be split — the server said what was running and the client paired that with the
 * timetable summaries it had downloaded — which meant two copies of the rule and 1,112 routes' worth
 * of schedule data shipped so the client could redo the arithmetic. The lists cost 17 KB raw / 2.9 KB
 * gzipped, and the cursor means an unchanged answer costs nothing at all.
 *
 * THE EVIDENCE COMES FROM THE MERGED SNAPSHOT the map is drawn from, not the raw GTFS-R feed, which is
 * what this read originally and why it could never agree with the dots: the feed knows nothing about a
 * tram only TramTracker can name, a trip placed from the timetable, or a ghost. Those are exactly the
 * classes the dots distinguish, and they exist only after the merge (see evidenceOf).
 *
 * COMPUTED FOR THE SERVER'S "NOW". A client with its clock frozen on a past instant is served today's
 * dots — the route lists are a statement about the live network, and nothing here reads the archive.
 */
async function buildRoutes(): Promise<SyncSections["routes"]> {
  const now = Date.now();
  const nowSeconds = Math.floor(now / 1000);
  const routes = getAppRoutes();
  const known = new Set(routes.map((route) => String(route.id)));
  const [snapshot, schedules] = await Promise.all([
    vehicleSnapshot(),
    getRouteSchedules(),
  ]);
  const vehicles = [];
  for (const [routeId, records] of snapshot.byRoute) {
    if (!known.has(routeId)) continue;
    for (const record of records) vehicles.push(evidenceOf(record));
  }
  const evidence = shapeEvidence(vehicles, nowSeconds, VEHICLES.staleSeconds);
  // GTFS-R and TramTracker collapse into one claim: statusOf only ever asked whether either had the
  // route, and nothing downstream has ever read them apart.
  const running = new Set([
    ...evidence.routes.gtfsr,
    ...evidence.routes.tracker,
  ]);
  const buckets: Partial<Record<Status, RouteId[]>> = {};
  for (const route of routes) {
    const routeId = String(route.id);
    const status = routeScheduleStatus(
      schedules[routeId],
      running.has(routeId),
      evidence.routes.unplaced.has(routeId),
      now,
    );
    // Null is "no dot at all" — a route with no evidence and no service today. Leaving it out of every
    // bucket is how that reaches the client.
    if (status == null) continue;
    const bucket = buckets[status];
    if (bucket) bucket.push(route.id as RouteId);
    else buckets[status] = [route.id as RouteId];
  }
  // Sorted for legibility and so two builds of the same answer are byte-identical.
  for (const bucket of Object.values(buckets)) bucket.sort();
  return buckets;
}

const BUILDERS = {
  disruptions: buildDisruptions,
  routes: buildRoutes,
} satisfies { [K in SyncSectionName]: () => Promise<SyncSections[K]> };

export const SECTION_NAMES = Object.keys(BUILDERS) as SyncSectionName[];

/**
 * The last build of each section, and when it happened.
 *
 * A CACHE, NOT A CURSOR. It holds only the CURRENT answer — there is no window of past states and
 * nothing a client can name, because /api/sync is stateless: every response is the whole picture and
 * the server remembers nothing about who asked. This exists for one reason, below.
 */
const built = new Map<
  SyncSectionName,
  { builtAt: number; data: SyncSections[SyncSectionName] }
>();

/**
 * One section, rebuilt only if its OWN source could have moved since it was last built.
 *
 * The batch window is the minimum across the sources, so a section whose source is slower than that
 * is reached several times per interval of its own. Rebuilding it then can only reassemble an answer
 * nothing has changed — and for `disruptions` that is both alert feeds walked and filtered, four times
 * a minute, for sources that cache for sixty seconds.
 *
 * Invisible to a client: it gets the same bytes either way.
 */
async function sectionOf<K extends SyncSectionName>(
  name: K,
  now: number,
): Promise<SyncSections[K]> {
  const held = built.get(name);
  if (held && now - held.builtAt < SYNC.sourceMs[name])
    return held.data as SyncSections[K];
  const data = (await BUILDERS[name]()) as SyncSections[K];
  built.set(name, { builtAt: now, data });
  return data;
}

/** Every section as of one instant, with the instant. */
export type SyncBatch = {
  /** EVERY section — syncBatch builds the whole registry, so a caller never has to ask which ones
   *  are present. */
  sections: SyncSections;
  /** Server clock, ms — when this batch was BUILT. How old the answer is, which is what lets a client
   *  ask again exactly when it expires instead of on a fixed beat of its own. */
  timestamp: number;
};

let batch: SyncBatch | null = null;
let building: Promise<SyncBatch> | null = null;

/**
 * The current batch, rebuilt only once it is older than SYNC.batchMs.
 *
 * Every request inside that window gets the same one, because none of the sources behind it can have
 * produced a new answer yet — the same reason /api/gtfs/vehiclepositions serves its merged snapshot
 * and the sweep serves its boards. Concurrent callers share one build rather than each running all
 * three builders.
 */
export async function syncBatch(): Promise<SyncBatch> {
  const now = Date.now();
  if (batch && now - batch.timestamp < SYNC.batchMs) return batch;
  if (building) return building;
  building = (async () => {
    // In parallel: they share no state, and one being slow should not hold up the others.
    const entries = await Promise.all(
      SECTION_NAMES.map(
        async (name) => [name, await sectionOf(name, now)] as const,
      ),
    );
    batch = {
      // The cast is the price of a heterogeneous registry: each builder's type is checked where it
      // is declared (see BUILDERS), and the key and value here come from the same entry. It is
      // complete because SECTION_NAMES is the registry's own key list.
      sections: Object.fromEntries(entries) as SyncSections,
      timestamp: now,
    };
    return batch;
  })().finally(() => {
    building = null;
  });
  return building;
}

/**
 * Which shapes of the named routes have something on them — the input the per-variant dots need.
 *
 * Asked for when a client EXPANDS a route, because that is when it has variants to draw dots for. Its
 * own answer rather than a section: the question is "these routes", so there is no network-wide state
 * for a cursor to name. It rides the same poll (see useSync), so an open row's dots advance with
 * everything else rather than on a timer of their own.
 *
 * Scoped to the routes asked about, not filtered from a network-wide pass: the snapshot is indexed by
 * route, so this reads only what was asked for.
 */
export async function shapeEvidenceFor(routeIds: string[]): Promise<SyncShapes> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const wanted = new Set(routeIds);
  const snapshot = await vehicleSnapshot();
  const vehicles = [];
  // Indexed by route, so an unknown id simply has nothing — the caller's list is a client's claim about
  // what it has open and is not validated against the route table.
  for (const [routeId, records] of snapshot.byRoute)
    if (wanted.has(routeId))
      for (const record of records) vehicles.push(evidenceOf(record));
  const { gtfsr, tracker, unplaced } = shapeEvidence(
    vehicles,
    nowSeconds,
    VEHICLES.staleSeconds,
  );
  return {
    gtfsr: [...gtfsr].sort(),
    tracker: [...tracker].sort(),
    unplaced: [...unplaced].sort(),
  };
}
