import { getKey, getTimestamp } from "@/app/util";
import {
  Direction,
  Incrementality,
  OccupancyStatus,
  ScheduleRelationship,
} from "@/types/common";
import { FeedEntity, VehiclePositions } from "@/types/vehiclepositions";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import cache from "memory-cache";

// GTFS-Realtime "Yarra Trams - Vehicle Positions" feed (protobuf binary).
// Endpoint URL, key header name, and key value come from the environment so
// nothing portal-specific is hardcoded. The tram feed refreshes every ~60s and
// is rate-limited (~24 calls / 60s), so we cache the decoded result for 20s.
const URL = process.env.PTV_GTFSR_VEHICLEPOSITIONS_URL;
const KEY = process.env.PTV_GTFSR_KEY;
const KEY_HEADER = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
const CACHE_MS = 5000;

const EMPTY: VehiclePositions = {
  entity: [],
  header: { gtfs_realtime_version: "2.0", timestamp: 0 },
};

// ─── Recently-seen memory ──────────────────────────────────────────────────
// Trams occasionally drop out of the feed mid-route (a missed AVM report, a
// dead spot) and reappear moments later. To keep them on the map instead of
// flickering out, we remember the last position of every vehicle and merge the
// still-recent ones back into the response. A fresh sighting always overrides
// the remembered copy (same key), so live positions win.
const INCLUDE_MS = 10 * 60_000; // keep surfacing a vanished tram for 10 minutes
const FORGET_MS = 15 * 60_000; // then drop it from memory entirely

type Remembered = { entity: FeedEntity; storedAt: number };
const seen = new Map<string, Remembered>();

// Identify a physical tram: fleet id first, then trip, then the feed entity id.
function vehicleKey(e: FeedEntity): string {
  return e.vehicle?.vehicle?.id ?? e.vehicle?.trip?.trip_id ?? e.id;
}

// Fold a fresh feed (or null, when the upstream fetch failed) into the memory
// and return the merged list: fresh vehicles plus any remembered within the
// include window, minus anything past the forget window.
function mergeWithRemembered(fresh: VehiclePositions | null): VehiclePositions {
  const now = Date.now();

  if (fresh) {
    for (const entity of fresh.entity) {
      seen.set(vehicleKey(entity), { entity, storedAt: now });
    }
  }
  for (const [key, remembered] of seen) {
    if (now - remembered.storedAt > FORGET_MS) seen.delete(key);
  }

  const freshIds = new Set((fresh?.entity ?? []).map(vehicleKey));
  const entity: FeedEntity[] = fresh ? [...fresh.entity] : [];
  for (const [key, remembered] of seen) {
    if (freshIds.has(key)) continue; // a live sighting already covers this tram
    if (now - remembered.storedAt <= INCLUDE_MS) entity.push(remembered.entity);
  }

  return {
    header: fresh?.header ?? { ...EMPTY.header, timestamp: Math.floor(now / 1000) },
    entity,
  };
}

let pending: Promise<Response> | null = null;

export async function GET(request: Request) {
  const key = getKey(request.url);
  const cached = cache.get(key);
  if (cached) return json(cached);

  if (!URL || !KEY) {
    console.warn(
      getTimestamp(),
      "GTFS-R not configured (set PTV_GTFSR_VEHICLEPOSITIONS_URL and PTV_GTFSR_KEY).",
    );
    return json(JSON.stringify(mergeWithRemembered(null)));
  }

  if (pending) return pending;

  pending = (async () => {
    try {
      const response = await fetch(URL, {
        cache: "no-store",
        headers: { [KEY_HEADER]: KEY },
      });
      console.info(getTimestamp(), "GET", response.status, URL);
      // On a failed fetch, still serve the remembered vehicles (don't age them
      // off a bad response) rather than blanking the map.
      if (!response.ok) return json(JSON.stringify(mergeWithRemembered(null)));

      const buffer = new Uint8Array(await response.arrayBuffer());
      const feed =
        GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
      const body = JSON.stringify(mergeWithRemembered(normalize(feed)));
      cache.put(key, body, CACHE_MS);
      return json(body);
    } catch (error) {
      console.error(getTimestamp(), "Failed to read GTFS-R feed.", error);
      return json(JSON.stringify(mergeWithRemembered(null)));
    } finally {
      pending = null;
    }
  })();

  return pending;
}

const json = (body: BodyInit) =>
  new Response(body, { headers: { "Content-Type": "application/json" } });

function num(value: unknown): number {
  if (value == null) return 0;
  // protobuf.js may represent 64-bit ints as Long objects.
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}

function normalize(
  feed: GtfsRealtimeBindings.transit_realtime.FeedMessage,
): VehiclePositions {
  return {
    header: {
      gtfs_realtime_version: feed.header?.gtfsRealtimeVersion ?? "2.0",
      incrementality: feed.header?.incrementality as Incrementality | undefined,
      timestamp: num(feed.header?.timestamp),
    },
    entity: (feed.entity ?? [])
      .filter((entity) => entity.vehicle)
      .map((entity) => {
        const v = entity.vehicle!;
        return {
          id: entity.id,
          vehicle: {
            trip: v.trip
              ? {
                  trip_id: v.trip.tripId ?? undefined,
                  route_id: v.trip.routeId ?? undefined,
                  direction_id: v.trip.directionId as Direction | undefined,
                  start_time: v.trip.startTime ?? undefined,
                  start_date: v.trip.startDate ?? undefined,
                  schedule_relationship: v.trip.scheduleRelationship as
                    | ScheduleRelationship
                    | undefined,
                }
              : undefined,
            vehicle: v.vehicle?.id ? { id: v.vehicle.id } : undefined,
            position: v.position
              ? {
                  latitude: v.position.latitude,
                  longitude: v.position.longitude,
                  bearing: v.position.bearing ?? undefined,
                }
              : undefined,
            occupancy_status: v.occupancyStatus as OccupancyStatus | undefined,
            timestamp: num(v.timestamp),
          },
        };
      }),
  };
}
