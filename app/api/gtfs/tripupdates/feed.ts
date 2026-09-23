import { pollForever } from "@/app/lib/poll";
import { resolveTripId } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import cache from "memory-cache";

// GTFS-Realtime TripUpdates: per-stop arrival/departure delays keyed by the live
// GTFS trip_id. The PTV Timetable `pattern/run` endpoint returns NO real-time for
// trams (and is patchy for other modes), so this feed is our source of estimated
// times for a selected vehicle's stop timeline. Vic OpenData publishes it as a
// sibling of the vehicle-positions feed (…/vehicle-positions → …/trip-updates),
// reusing the same key. Each mode's URL is taken from its PTV_GTFSR_*_TRIPUPDATES_URL
// env var when set, otherwise derived from the vehicle-positions URL.

// One flattened stop update: the schedule delay (seconds, +late/-early) at a stop, and WHICH of the
// stop's two timetabled times it is a delay against. The distinction is vacuous for trams, metro and
// buses — their stop_times repeat one time for arrival and departure at every intermediate stop — but
// V/Line states real dwells (25% of its intermediate stops, 2 minutes at the 90th percentile, 12 at the
// worst) and publishes a departure-only update at 32% of the stops it covers. Anchoring one of those at
// the arrival put the train a whole station stand from where the feed had said it would be.
export type StopDelay = {
  delay: number | null;
  /** Which timetabled time `delay` is measured against. Absent means the feed stated neither. */
  from?: "arrival" | "departure";
  stopSequence: number;
};

const CACHE_KEY = "gtfs:tripupdates:index";
const CACHE_MS = 20_000; // estimates refresh often; matches the run/departures TTL

type FeedConfig = { key: string | undefined; keyHeader: string; url: string };

// Per mode: explicit trip-updates URL env var, the vehicle-positions URL to derive
// from as a fallback, and the key env var.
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
    // Explicit override wins; otherwise derive from the vehicle-positions URL.
    const url =
      process.env[tuEnv] ??
      process.env[vpEnv]?.replace("vehicle-positions", "trip-updates");
    if (!url) continue;
    out.push({ url, key: process.env[keyEnv] ?? defaultKey, keyHeader });
  }
  return out;
}

let pending: Promise<Delays> | null = null;

/** Resolved trip ids, keyed the same way the vehicle-positions pass keys its own cache. */
const resolvedTripCache = new Map<string, string>();

/** The id the REST of the app will ask for, alongside the one the feed states.
 *
 *  The vehicle-positions feed rewrites every trip id through resolveTripId, because PTV's realtime
 *  references a different schedule version than the GTFS we ingest — so the app keys everything off the
 *  resolved id. This index was keyed off the RAW one, which meant a caller could never find what it held
 *  for any mode whose versions differ wholesale. Measured when this was fixed: 68 of 68 tram vehicles and
 *  18 of 18 V/Line vehicles had their id rewritten, every raw id WAS in this feed, and none of the
 *  resolved ones were — so both modes' estimated times were silently unreachable, while metro and bus
 *  mostly matched and so looked fine. (For those two the rewrite HELPS: the resolved id matched more
 *  often than the raw one, 79 against 71 and 227 against 191.)
 *
 *  Indexed under both, rather than resolved-only: the raw id is what an archived or otherwise
 *  unresolvable trip is still known by, and the two agree for most trips anyway. */
function indexKeys(trip: transit_realtime.ITripDescriptor): {
  /** The raw id, when it differs from the resolved one: the same trip's second key. An enumerating
   *  caller has to skip these or it sees every trip twice — which drew a second ghost next to the real
   *  marker for every vehicle whose id gets rewritten (all V/Line and all trams). */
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

async function buildIndex(): Promise<Delays> {
  const index = new Map<string, StopDelay[]>();
  const aliases = new Set<string>();
  await Promise.all(
    getConfigs().map(async ({ url, key, keyHeader }) => {
      try {
        const res = await fetch(url, {
          cache: "no-store",
          headers: key ? { [keyHeader]: key } : {},
        });
        if (!res.ok) {
          console.warn(getTimestamp(), "trip-updates", res.status, url);
          return;
        }
        const feed = transit_realtime.FeedMessage.decode(
          new Uint8Array(await res.arrayBuffer()),
        );
        for (const entity of feed.entity ?? []) {
          const tu = entity.tripUpdate;
          const tripId = tu?.trip?.tripId;
          if (!tu || !tripId) continue;
          const updates: StopDelay[] = [];
          for (const stu of tu.stopTimeUpdate ?? []) {
            // Prefer the arrival delay; fall back to departure. A set arrival/departure
            // with no explicit delay decodes as 0 (on time), which is what we want.
            const delay = stu.arrival?.delay ?? stu.departure?.delay ?? null;
            updates.push({
              stopSequence: Number(stu.stopSequence ?? 0),
              delay,
              // Recorded rather than assumed, so a reader can place the delay against the right time.
              ...(stu.arrival?.delay != null
                ? ({ from: "arrival" } as const)
                : stu.departure?.delay != null
                  ? ({ from: "departure" } as const)
                  : {}),
            });
          }
          // Under both the feed's id and the one the app resolves it to — see indexKeys.
          if (updates.length) {
            const { keys, alias } = indexKeys(tu.trip!);
            for (const key of keys) index.set(key, updates);
            if (alias) aliases.add(alias);
          }
        }
      } catch (error) {
        console.error(getTimestamp(), "trip-updates fetch failed", url, error);
      }
    }),
  );
  return { index, aliases };
}

// The whole trip-updates index (all modes), cached briefly. Coalesces concurrent
// callers onto one in-flight fetch.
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

/** Every trip the feed carries delays for.
 *
 *  For callers that need to ENUMERATE the feed rather than ask about one trip — scheduled-positions
 *  places trips whose vehicle isn't reporting a position at all, and those exist in numbers: metro
 *  publishes 131 trip-updates against 86 vehicles with a trip, buses 333 against 306.
 *
 *  Note the index holds each trip under both its raw and resolved id (see indexKeys), so an enumerating
 *  caller sees some trips twice. Filtering by what the static schedule knows drops the duplicates, since
 *  the raw id is the one our GTFS does not have. */
/** Keep the delay index current: it is one upstream call behind every estimated time on the map, and
 *  the first caller should not be the one who pays for it. */
export function startDelayPolling(): void {
  pollForever("trip updates", CACHE_MS, () => getAllTripDelays(), 6_000);
}

export async function getAllTripDelays(): Promise<Map<string, StopDelay[]>> {
  const { index, aliases } = await getIndex();
  // One entry per trip: the resolved id, which is what the rest of the app keys off.
  return new Map([...index].filter(([tripId]) => !aliases.has(tripId)));
}

// Per-stop delays for one live trip, or [] when the feed carries none for it.
export async function getTripStopDelays(tripId: string): Promise<StopDelay[]> {
  const { index } = await getIndex();
  return index.get(tripId) ?? [];
}
