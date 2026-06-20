import {
  Direction,
  Incrementality,
  OccupancyStatus,
  ScheduleRelationship,
} from "@/types/common";
import { VehiclePositions } from "@/types/vehiclepositions";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import cache from "memory-cache";
import { getKey, getTimestamp } from "@/app/util";

// GTFS-Realtime "Yarra Trams - Vehicle Positions" feed (protobuf binary).
// Endpoint URL, key header name, and key value come from the environment so
// nothing portal-specific is hardcoded. The tram feed refreshes every ~60s and
// is rate-limited (~24 calls / 60s), so we cache the decoded result for 20s.
const URL = process.env.PTV_GTFSR_VEHICLEPOSITIONS_URL;
const KEY = process.env.PTV_GTFSR_KEY;
const KEY_HEADER = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
const CACHE_MS = 20000;

const EMPTY: VehiclePositions = {
  entity: [],
  header: { gtfs_realtime_version: "2.0", timestamp: 0 },
};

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
    return json(JSON.stringify(EMPTY));
  }

  if (pending) return pending;

  pending = (async () => {
    try {
      const response = await fetch(URL, {
        cache: "no-store",
        headers: { [KEY_HEADER]: KEY },
      });
      console.info(getTimestamp(), "GET", response.status, URL);
      if (!response.ok) return json(JSON.stringify(EMPTY));

      const buffer = new Uint8Array(await response.arrayBuffer());
      const feed =
        GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buffer);
      const body = JSON.stringify(normalize(feed));
      cache.put(key, body, CACHE_MS);
      return json(body);
    } catch (error) {
      console.error(getTimestamp(), "Failed to read GTFS-R feed.", error);
      return json(JSON.stringify(EMPTY));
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
