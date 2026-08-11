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

// One flattened stop update: the schedule delay (seconds, +late/-early) at a stop.
export type StopDelay = { stopSequence: number; delay: number | null };

const CACHE_KEY = "gtfs:tripupdates:index";
const CACHE_MS = 20_000; // estimates refresh often; matches the run/departures TTL

type FeedConfig = { url: string; key: string | undefined; keyHeader: string };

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

let pending: Promise<Map<string, StopDelay[]>> | null = null;

async function buildIndex(): Promise<Map<string, StopDelay[]>> {
  const index = new Map<string, StopDelay[]>();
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
            });
          }
          if (updates.length) index.set(tripId, updates);
        }
      } catch (error) {
        console.error(getTimestamp(), "trip-updates fetch failed", url, error);
      }
    }),
  );
  return index;
}

// The whole trip-updates index (all modes), cached briefly. Coalesces concurrent
// callers onto one in-flight fetch.
async function getIndex(): Promise<Map<string, StopDelay[]>> {
  const hit = cache.get(CACHE_KEY) as Map<string, StopDelay[]> | null;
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

// Per-stop delays for one live trip, or [] when the feed carries none for it.
export async function getTripStopDelays(tripId: string): Promise<StopDelay[]> {
  const index = await getIndex();
  return index.get(tripId) ?? [];
}
