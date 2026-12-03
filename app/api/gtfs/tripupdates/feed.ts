import { processShared } from "@/app/lib/process-shared";
import { registerCache, registerMap } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { pollForever } from "@/app/lib/poll";
import { resolveTripId } from "@/app/api/util";
import { fetchRealtimeFeed } from "@/app/api/gtfs/realtime-fetch";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import { cache } from "@/app/api/shared-cache";

// GTFS-Realtime TripUpdates: per-stop delays keyed by the live trip_id. PTV's `pattern/run` returns no
// real-time for trams (and is patchy elsewhere), so this is our source of estimated times. Vic OpenData
// publishes it as a sibling of the vehicle-positions feed (…/vehicle-positions → …/trip-updates) on the
// same key; a PTV_GTFSR_*_TRIPUPDATES_URL env var overrides the derived URL.

// The schedule delay (seconds, +late/-early) at a stop, and which of its two timetabled times it is
// against. Vacuous for trams, metro and buses (one time for both), but V/Line has real dwells (2 minutes
// at the 90th percentile) and publishes departure-only updates at 32% of its stops; anchoring one at the
// arrival put the train a whole station stand off.
export type StopDelay = {
  delay: number | null;
  /** Which timetabled time `delay` is measured against. Absent means the feed stated neither. */
  from?: "arrival" | "departure";
  stopSequence: number;
};

const CACHE_KEY = "gtfs:tripupdates:index";
const CACHE_MS = 20_000; // estimates refresh often; matches the run/departures TTL

type FeedConfig = { key: string | undefined; keyHeader: string; url: string };

// Per mode: explicit trip-updates URL env var, vehicle-positions URL to derive from, key env var.
const FEED_DEFS: [tuEnv: string, vpEnv: string, keyEnv: string][] = [
  [
    "PTV_GTFSR_TRIPUPDATES_URL",
    "PTV_GTFSR_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_KEY",
  ],
  [
    "PTV_GTFSR_METRO_TRIPUPDATES_URL",
    "PTV_GTFSR_METRO_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_METRO_KEY",
  ],
  [
    "PTV_GTFSR_BUS_TRIPUPDATES_URL",
    "PTV_GTFSR_BUS_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_BUS_KEY",
  ],
  [
    "PTV_GTFSR_REGIONAL_TRIPUPDATES_URL",
    "PTV_GTFSR_REGIONAL_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_REGIONAL_KEY",
  ],
];

function getConfigs(): FeedConfig[] {
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const defaultKey = process.env.PTV_GTFSR_KEY;
  const out: FeedConfig[] = [];
  for (const [tuEnv, vpEnv, keyEnv] of FEED_DEFS) {
    const url =
      process.env[tuEnv] ??
      process.env[vpEnv]?.replace("vehicle-positions", "trip-updates");
    if (!url) continue;
    out.push({ url, key: process.env[keyEnv] ?? defaultKey, keyHeader });
  }
  return out;
}

let pending: Promise<Delays> | null = null;

/** Keyed the same way as the vehicle-positions pass's own cache. */
const resolvedTripCache = processShared(
  "tripupdates:v1",
  "resolvedTripCache",
  () => new Map<string, string>(),
);

/** The id the rest of the app will ask for, alongside the one the feed states.
 *
 *  The vehicle-positions feed rewrites every trip id through resolveTripId (PTV's realtime references a
 *  different schedule version than the GTFS we ingest), and the app keys off the resolved id. Keyed on
 *  the raw id alone, all 68 tram and 18 V/Line vehicles' estimates were unreachable.
 *
 *  Indexed under both: the raw id is what an archived or unresolvable trip is still known by. */
function indexKeys(trip: transit_realtime.ITripDescriptor): {
  /** The raw id, when it differs from the resolved one. An enumerating caller must skip these or it sees
   *  every rewritten trip twice (a second ghost beside every V/Line and tram marker). */
  alias: string | null;
  keys: string[];
} {
  const tripId = trip.tripId;
  if (!tripId) return { alias: null, keys: [] };
  const key = `${tripId}|${trip.routeId ?? ""}|${trip.startTime ?? ""}|${trip.startDate ?? ""}|${trip.directionId ?? ""}`;
  let resolved = resolvedTripCache.get(key);
  if (resolved === undefined) {
    try {
      resolved = resolveTripId(tripId, {
        routeId: trip.routeId,
        startTime: trip.startTime,
        startDate: trip.startDate,
        directionId: trip.directionId ?? null,
      });
    } catch {
      resolved = tripId; // DB not ready / lookup failed — the raw id still works for most trips
    }
    if (resolvedTripCache.size > 20_000) resolvedTripCache.clear();
    resolvedTripCache.set(key, resolved);
  }
  return resolved === tripId
    ? { alias: null, keys: [tripId] }
    : { alias: tripId, keys: [tripId, resolved] };
}

type Delays = { aliases: Set<string>; index: Map<string, StopDelay[]> };

const DELAYS_KEEP_MS = 2 * 60_000;

async function buildIndex(): Promise<Delays> {
  const index = new Map<string, StopDelay[]>();
  const aliases = new Set<string>();
  await Promise.all(
    getConfigs().map(async ({ url, key, keyHeader }) => {
      // A few polls' grace: an old delay still beats the bare timetable, but not for long.
      const feed = await fetchRealtimeFeed(
        "trip-updates",
        { url, key, keyHeader },
        { keepFor: DELAYS_KEEP_MS },
      );
      for (const entity of feed?.entity ?? []) {
        const tu = entity.tripUpdate;
        const tripId = tu?.trip?.tripId;
        if (!tu || !tripId) continue;
        const updates: StopDelay[] = [];
        for (const stu of tu.stopTimeUpdate ?? []) {
          // A set arrival/departure with no explicit delay decodes as 0 (on time), as we want.
          const delay = stu.arrival?.delay ?? stu.departure?.delay ?? null;
          updates.push({
            stopSequence: Number(stu.stopSequence ?? 0),
            delay,
            // Recorded so a reader can place the delay against the right time.
            ...(stu.arrival?.delay != null
              ? ({ from: "arrival" } as const)
              : stu.departure?.delay != null
                ? ({ from: "departure" } as const)
                : {}),
          });
        }
        // Under both ids; see indexKeys.
        if (updates.length) {
          const { keys, alias } = indexKeys(tu.trip!);
          for (const key of keys) index.set(key, updates);
          if (alias) aliases.add(alias);
        }
      }
    }),
  );
  return { index, aliases };
}

// Coalesces concurrent callers onto one in-flight fetch.
async function getIndex(): Promise<Delays> {
  const hit = cache.get(CACHE_KEY) as Delays | null;
  if (hit) return hit;
  if (pending) return pending;
  pending = buildIndex()
    .then((index) => {
      cache.put(CACHE_KEY, index, CACHE_MS);
      return index;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

/** Keep the delay index current: it is one upstream call behind every estimated time on the map, and
 *  the first caller should not be the one who pays for it. */
export function startDelayPolling(): void {
  pollForever("trip updates", CACHE_MS, () => getAllTripDelays(), 6_000);
}

/** Every trip the feed carries delays for, once each under its resolved id. For callers that enumerate:
 *  scheduled-positions places trips whose vehicle reports no position (metro publishes 131 trip-updates
 *  against 86 vehicles with a trip). */
export async function getAllTripDelays(): Promise<Map<string, StopDelay[]>> {
  const { index, aliases } = await getIndex();
  return new Map([...index].filter(([tripId]) => !aliases.has(tripId)));
}

export async function getTripStopDelays(tripId: string): Promise<StopDelay[]> {
  const { index } = await getIndex();
  return index.get(tripId) ?? [];
}

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
  resolvedTripCache.clear();
});

// Sizes for /api/debug/memory.
registerCache("tripupdates", cache);
registerMap("gtfs/tripupdates/feed.resolvedTripCache", resolvedTripCache);
