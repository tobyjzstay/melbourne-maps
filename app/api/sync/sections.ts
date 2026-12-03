import { processShared } from "@/app/lib/process-shared";
import { registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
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
 * The sections /api/sync serves; adding one is adding an entry to BUILDERS.
 *
 * Every source behind these has its own server-side poller, so building a section only reads cached
 * state and never waits on an upstream; one slow API can't stall the bundle.
 */

/** Which routes have an active disruption, as route ids only (the text is /api/disruptions', fetched
 *  when a panel opens). Unions GTFS-R Service Alerts (tram and metro; bus and V/Line 403 for our
 *  key) with the PTV Timetable API: they share no identifier, so no dedupe. Mode-wide alerts
 *  (route_type, no route_id) light nothing. */
async function buildDisruptions(): Promise<SyncSections["disruptions"]> {
  const [alerts, ptv] = await Promise.all([
    getServiceAlerts(),
    getPtvDisruptions(),
  ]);
  const known = new Set(getAppRoutes().map((route) => String(route.id)));
  const nowSeconds = Math.floor(Date.now() / 1000);
  const disruptions = new Set<string>();
  for (const disruption of [...alerts, ...ptv]) {
    // Planned works are most of the PTV source; including them lit almost the whole app.
    if (!isDisruptionActive(disruption, nowSeconds)) continue;
    for (const routeId of disruption.routeIds)
      if (known.has(routeId)) disruptions.add(routeId);
  }
  // Sorted so two builds of the same answer are byte-identical.
  return [...disruptions].sort() as RouteId[];
}

/**
 * The status dot for every route, bucketed by Status (SCHEDULED included), so the client renders what
 * it is told rather than redoing the rule from schedule data.
 *
 * Evidence comes from the merged snapshot the map is drawn from, not the raw GTFS-R feed:
 * TramTracker-only trams, timetable-placed trips and ghosts exist only after the merge (see
 * evidenceOf). Computed for the server's now; a client frozen on a past instant still gets today's
 * dots.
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
  // statusOf only asks whether either source has the route, so the two collapse into one.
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
    // null: no evidence and no service today, so no dot.
    if (status == null) continue;
    const bucket = buckets[status];
    if (bucket) bucket.push(route.id as RouteId);
    else buckets[status] = [route.id as RouteId];
  }
  // Sorted so two builds of the same answer are byte-identical.
  for (const bucket of Object.values(buckets)) bucket.sort();
  return buckets;
}

const BUILDERS = {
  disruptions: buildDisruptions,
  routes: buildRoutes,
} satisfies { [K in SyncSectionName]: () => Promise<SyncSections[K]> };

export const SECTION_NAMES = Object.keys(BUILDERS) as SyncSectionName[];

/** The last build of each section: only the current answer, not a cursor (/api/sync is stateless). */
const built = processShared(
  "sync-sections:v1",
  "built",
  () => new Map<
  SyncSectionName,
  { builtAt: number; data: SyncSections[SyncSectionName] }
>(),
);

/**
 * One section, rebuilt only if its own source could have moved since. The batch window is the minimum
 * across sources, so a slower source is otherwise rebuilt several times per interval for nothing
 * (disruptions: both alert feeds walked four times a minute for sources that cache for sixty seconds).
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

export type SyncBatch = {
  sections: SyncSections;
  /** Server clock, ms, when this batch was built, so a client can re-ask exactly when it expires. */
  timestamp: number;
};

let batch: SyncBatch | null = null;
let building: Promise<SyncBatch> | null = null;

/**
 * The current batch, rebuilt only once older than SYNC.batchMs: no source behind it can have a newer
 * answer inside that window. Concurrent callers share one build.
 */
export async function syncBatch(): Promise<SyncBatch> {
  const now = Date.now();
  if (batch && now - batch.timestamp < SYNC.batchMs) return batch;
  if (building) return building;
  building = (async () => {
    const entries = await Promise.all(
      SECTION_NAMES.map(
        async (name) => [name, await sectionOf(name, now)] as const,
      ),
    );
    batch = {
      // Safe cast: each builder is type-checked in BUILDERS, and SECTION_NAMES is its own key list.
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
 * Which shapes of the named routes have something on them, for the per-variant dots of a route a client
 * has expanded. Not a section, since it is per-request; it rides the same poll (see useSync) so an open
 * row's dots advance with everything else.
 */
export async function shapeEvidenceFor(routeIds: string[]): Promise<SyncShapes> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const wanted = new Set(routeIds);
  const snapshot = await vehicleSnapshot();
  const vehicles = [];
  // The client's list is not validated against the route table; an unknown id just matches nothing.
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

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  built.clear();
});

// Sizes for /api/debug/memory.
registerMap("sync/sections.built", built);
