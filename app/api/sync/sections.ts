import type { RouteId } from "@/generated/route-ids";
import type { SyncSectionName, SyncSections } from "@/types/sync";
import { type Held, createCursorStore } from "@/app/api/cursor-store";
import { getServiceAlerts } from "@/app/api/gtfs/servicealerts/feed";
import { getPtvDisruptions } from "@/app/api/gtfs/servicealerts/ptv";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import {
  getAppRoutes,
  shapeVehicleAttributes,
  tripShapeId,
} from "@/app/api/util";
import { SYNC, VEHICLES } from "@/app/constants";
import { type EvidenceVehicle, shapeEvidence } from "@/app/lib/live-evidence";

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

/** A section's data, when it last CHANGED, and the hash that decided that. The store owns all three
 *  — see app/api/cursor-store.ts, which /api/vehicles uses for the same job under a different idea of
 *  what a key is. */
export type Built<K extends SyncSectionName> = Held<SyncSections[K]>;

/** Disruptions from both sources: the GTFS-R Service Alerts feed (tram and metro only — the bus and
 *  V/Line feeds 403 for our key) and the PTV Timetable API, which covers every mode.
 *
 *  Unioned, not deduped: they share no identifier and are not one-to-one, and each item carries a
 *  `source` so the UI can say which feed it came from. This was /api/gtfs/servicealerts, which was
 *  misfiled — that namespace is GTFS table dumps and feed mirrors, and this is neither: the feed's
 *  own shape does not survive the parse, and half the content never came from GTFS at all. */
async function buildAlerts(): Promise<SyncSections["alerts"]> {
  const [alerts, ptv] = await Promise.all([
    getServiceAlerts(),
    getPtvDisruptions(),
  ]);
  return [...alerts, ...ptv];
}

/**
 * Which routes something is running, from both live sources.
 *
 * The same evidence rules the map applies to decide whether a vehicle counts as running at all —
 * stale fixes, trams parked at a layover — so a route's dot cannot claim something the map has
 * already discounted.
 */
async function buildRoutes(): Promise<SyncSections["routes"]> {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const attributes = await shapeVehicleAttributes();
  const known = new Set(getAppRoutes().map((route) => String(route.id)));
  const sweep = await sweepLiveTrams().catch(() => null);
  // By fleet number, which is what GTFS-R uses as a tram's vehicle id — so the two sources line up on
  // the same key, exactly as the map's own merge does.
  const swept = new Map(
    (sweep?.trams ?? []).map((tram) => [String(tram.vehicleNo), tram]),
  );
  const vehicles: EvidenceVehicle[] = [];
  const reported = new Set<string>();

  for (const { vehicle } of getLatestFeed()?.entity ?? []) {
    if (!vehicle) continue;
    const tripId = vehicle.trip?.tripId;
    const shapeId = tripId ? tripShapeId(tripId) : null;
    const routeId =
      (shapeId ? attributes.get(shapeId)?.routeId : undefined) ??
      vehicle.trip?.routeId;
    const fleetNumber = vehicle.vehicle?.id ?? "";
    if (fleetNumber) reported.add(fleetNumber);
    if (!routeId || !known.has(routeId)) continue;
    const tram = swept.get(fleetNumber);
    vehicles.push({
      vehicleId: fleetNumber || (tripId ?? ""),
      routeId,
      tripId,
      startDate: vehicle.trip?.startDate,
      startTime: vehicle.trip?.startTime,
      timestampSec:
        vehicle.timestamp != null ? Number(vehicle.timestamp) : null,
      // The sweep's verdict on a tram the feed also reports: parked is parked whichever source saw it.
      sweptLive: !!tram,
      atLayover: !!tram && (tram.atLayover || tram.awaitingRun),
    });
  }

  // Trams the feed does not carry at all — a third of the fleet, and route 30 entirely. The sweep
  // PLACED these, so they are `approximate`, which is what makes them tracker evidence rather than
  // GTFS-R evidence (see vehicleEvidence). Same distinction the map draws between a reported fix and
  // an estimate.
  for (const [fleetNumber, tram] of swept) {
    if (reported.has(fleetNumber)) continue;
    if (!tram.routeId || !known.has(tram.routeId)) continue;
    vehicles.push({
      vehicleId: fleetNumber,
      routeId: tram.routeId,
      approximate: true,
      sweptLive: true,
      atLayover: tram.atLayover || tram.awaitingRun,
      timestampSec: nowSeconds,
    });
  }

  const { routes } = shapeEvidence(vehicles, nowSeconds, VEHICLES.staleSeconds);
  // Sorted, so an unchanged answer hashes to an unchanged version.
  return {
    gtfsr: [...routes.gtfsr].sort() as RouteId[],
    tracker: [...routes.tracker].sort() as RouteId[],
  };
}

/**
 * What each tram the boards know is running, across all three of TramTracker's states.
 *
 * The search list is the caller, and it has to answer for a tram WITH THE TRAM MODE OFF — so this
 * cannot ride on the vehicle records, which are filtered to the modes a client is drawing. Two of the
 * three states have no position anyway.
 *
 * Sorted, so an unchanged fleet hashes to an unchanged answer and the cursor stays put: the sweep's
 * own iteration order is not stable across rebuilds, and churn here would re-send the section on every
 * tick for a fleet that had not moved.
 */
async function buildTrams(): Promise<SyncSections["trams"]> {
  const sweep = await sweepLiveTrams().catch(() => null);
  if (!sweep) return [];
  const out: SyncSections["trams"] = [
    ...sweep.trams.map((tram) => ({
      destination: tram.destination,
      headBoardRouteNo: tram.headBoardRouteNo,
      routeId: tram.routeId,
      routeNo: tram.routeNo,
      state: "live" as const,
      up: tram.up,
      vehicleNo: String(tram.vehicleNo),
    })),
    ...(sweep.unplaced ?? []).map((tram) => ({
      endedAt: tram.endedAt,
      headBoardRouteNo: tram.headBoardRouteNo,
      routeId: tram.routeId,
      routeNo: tram.routeNo,
      state: "unplaced" as const,
      up: tram.up,
      vehicleNo: String(tram.vehicleNo),
    })),
    ...(sweep.remembered ?? []).map((tram) => ({
      destination: tram.destination,
      headBoardRouteNo: tram.headBoardRouteNo,
      routeId: tram.routeId,
      routeNo: tram.routeNo,
      state: "remembered" as const,
      vehicleNo: String(tram.vehicleNo),
    })),
  ];
  return out.sort(
    (a, b) =>
      a.vehicleNo.localeCompare(b.vehicleNo) || a.state.localeCompare(b.state),
  );
}

const BUILDERS = {
  alerts: buildAlerts,
  routes: buildRoutes,
  trams: buildTrams,
} satisfies { [K in SyncSectionName]: () => Promise<SyncSections[K]> };

export const SECTION_NAMES = Object.keys(BUILDERS) as SyncSectionName[];

/**
 * How many past states of a patchable section are kept, so a client's cursor can be answered with a
 * patch rather than the whole thing. At the batch's own cadence this is about six minutes of history
 * — see createCursorStore for why being bounded is the correct behaviour and not a limit.
 */
const HISTORY = 24;

// Heterogeneous by section: `alerts` holds Disruption[] and `routes` a pair of id lists. The store is
// typed on the union and each section casts at its own boundary, which is the same price route.ts pays
// for a registry whose entries have different shapes. The cast is safe for the reason it is there:
// the key and the value come from the same BUILDERS entry.
const store = createCursorStore<SyncSections[SyncSectionName]>({
  history: HISTORY,
});

/**
 * One section, rebuilt only if its OWN source could have moved since it was last built.
 *
 * The batch window is the minimum across the sources, so a section whose source is slower than that
 * is reached several times per interval of its own. Rebuilding it then can only re-hash an answer
 * nothing has changed — and for `alerts` that is 211 KB to assemble and hash, four times a minute,
 * for a feed that caches for sixty seconds.
 *
 * This changes nothing a client can observe: the cursor moves only when the DATA does, so a section
 * that skips a rebuild and one that rebuilds to the same bytes are the same answer either way.
 */
async function sectionOf<K extends SyncSectionName>(
  name: K,
  now: number,
): Promise<Built<K>> {
  const recordedAt = store.recordedAt(name);
  const current = store.current(name);
  if (current && recordedAt != null && now - recordedAt < SYNC.sourceMs[name])
    return current as Built<K>;
  const data = (await BUILDERS[name]()) as SyncSections[K];
  return store.record(name, data, now) as Built<K>;
}

/** Every section as of one instant, with the instant. */
export type SyncBatch = {
  sections: Array<readonly [SyncSectionName, Built<SyncSectionName>]>;
  /** Server clock, ms — when this batch was BUILT. Not a cursor: the cursors are per-section and
   *  move only when their data does. This says how old the answer is, which is what lets a client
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
    const sections = await Promise.all(
      SECTION_NAMES.map(
        async (name) => [name, await sectionOf(name, now)] as const,
      ),
    );
    batch = { sections, timestamp: now };
    return batch;
  })().finally(() => {
    building = null;
  });
  return building;
}

/**
 * The state a client's cursor names, if it is still held.
 *
 * `undefined` means the cursor is older than the window (or from a previous process), and the caller
 * must send the section whole.
 */
export function stateAt<K extends SyncSectionName>(
  name: K,
  since: number,
): Built<K> | undefined {
  return store.stateAt(name, since) as Built<K> | undefined;
}
