import type { RouteId } from "@/generated/route-ids";
import type { SyncSectionName, SyncSections } from "@/types/sync";
import { createHash } from "node:crypto";
import { getServiceAlerts } from "@/app/api/gtfs/servicealerts/feed";
import { getPtvDisruptions } from "@/app/api/gtfs/servicealerts/ptv";
import { getLatestFeed } from "@/app/api/gtfs/vehiclepositions/feed";
import { sweepLiveTrams } from "@/app/api/tram-sweep";
import {
  getAppRoutes,
  shapeVehicleAttributes,
  tripShapeId,
} from "@/app/api/util";
import { VEHICLES } from "@/app/constants";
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

/** A section's data, when it last CHANGED, and the hash that decided that. */
export type Built<K extends SyncSectionName> = {
  /** Server clock, milliseconds — the client's cursor. Moves only when `hash` does. */
  changedAt: number;
  data: SyncSections[K];
  hash: string;
};

/** Short content hash. Not on the wire: it is only how the server tells a rebuild that changed
 *  something from the far more common one that did not. */
const hashOf = (value: unknown) =>
  createHash("sha1")
    .update(JSON.stringify(value))
    .digest("base64url")
    .slice(0, 10);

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

const BUILDERS = {
  alerts: buildAlerts,
  routes: buildRoutes,
} satisfies { [K in SyncSectionName]: () => Promise<SyncSections[K]> };

export const SECTION_NAMES = Object.keys(BUILDERS) as SyncSectionName[];

/**
 * How long a built section is reused before it is rebuilt.
 *
 * NOT how often the data changes — the sources refresh on their own schedules — but how often it is
 * worth asking them again. Alerts are 211 KB to assemble and hash, and change a few times a day; the
 * live route set is cheap and should track the snapshot.
 */
const TTL_MS: Record<SyncSectionName, number> = {
  alerts: 20_000,
  routes: 5_000,
};

/**
 * How many past states of a patchable section are kept, so a client's cursor can be answered with a
 * patch rather than the whole thing.
 *
 * Bounded deliberately. A client polling on the usual beat is one or two states behind; one that has
 * been asleep, or that is talking to a server restarted since, falls off the end and is sent the
 * section whole — which is the correct answer, not a failure. At the route set's five-second TTL
 * this is about two minutes of history.
 */
const HISTORY = 24;

type Held<K extends SyncSectionName> = {
  at: number;
  built: Built<K>;
  /** Past states, oldest first, for answering a cursor with a patch. */
  history: Built<K>[];
};

const held = new Map<SyncSectionName, Held<SyncSectionName>>();

/** One section, rebuilt only once its TTL has run out. */
export async function sectionOf<K extends SyncSectionName>(
  name: K,
): Promise<Built<K>> {
  const now = Date.now();
  const hit = held.get(name) as Held<K> | undefined;
  if (hit && now - hit.at < TTL_MS[name]) return hit.built;
  const data = (await BUILDERS[name]()) as SyncSections[K];
  const hash = hashOf(data);
  // The cursor moves only when the DATA does: a rebuild that produced the same answer leaves every
  // client's copy valid, which for alerts is almost every rebuild.
  const built: Built<K> =
    hit && hit.built.hash === hash ? hit.built : { changedAt: now, data, hash };
  const history =
    hit && hit.built !== built
      ? [...hit.history, hit.built].slice(-HISTORY)
      : (hit?.history ?? []);
  held.set(name, { at: now, built, history } as Held<SyncSectionName>);
  return built;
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
  const hit = held.get(name) as Held<K> | undefined;
  if (!hit) return undefined;
  if (hit.built.changedAt === since) return hit.built;
  return hit.history.find((state) => state.changedAt === since);
}
