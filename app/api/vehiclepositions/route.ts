import { getKey, getTimestamp } from "@/app/util";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import cache from "memory-cache";

const CACHE_MS = 5000;
const FORGET_MS = 15 * 60_000;

const EMPTY_FEED_MESSAGE: transit_realtime.IFeedMessage = {
  entity: [],
  header: { gtfsRealtimeVersion: "2.0", timestamp: 0 },
};

let lastMerged: transit_realtime.IFeedMessage | null = null;
let pending: Promise<Response> | null = null;

export async function GET(request: Request) {
  const cacheKey = getKey(request.url);
  const cached = cache.get(cacheKey);
  if (cached) return json(cached);

  const key = process.env.PTV_GTFSR_KEY;
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const url = process.env.PTV_GTFSR_VEHICLEPOSITIONS_URL;

  if (!url) {
    console.error(getTimestamp(), "Missing PTV_GTFSR_VEHICLEPOSITIONS_URL environment variable.");
    return json(JSON.stringify(merge(EMPTY_FEED_MESSAGE)));
  }

  if (pending) return pending;

  pending = (async () => {
    try {
      const response = await fetch(url, {
        cache: "no-store",
        headers: key ? { [keyHeader]: key } : {},
      });
      console.info(getTimestamp(), request.method, response.status, url);
      if (!response.ok) return json(JSON.stringify(merge(EMPTY_FEED_MESSAGE)));

      const buffer = new Uint8Array(await response.arrayBuffer());
      const feedMessage = transit_realtime.FeedMessage.decode(buffer);
      lastMerged = merge(feedMessage);
      const body = JSON.stringify(lastMerged);
      cache.put(cacheKey, body, CACHE_MS);
      return json(body);
    } catch (error) {
      console.error(getTimestamp(), "Failed to read GTFS-R feed.", error);
      return json(JSON.stringify(merge(EMPTY_FEED_MESSAGE)));
    } finally {
      pending = null;
    }
  })();

  return pending;
}

function merge(feedMessage: transit_realtime.IFeedMessage): transit_realtime.IFeedMessage {
  const nowSec = Math.floor(Date.now() / 1000);

  const byVehicleId = new Map<string, transit_realtime.IFeedEntity>();
  for (const entity of [...(lastMerged?.entity ?? []), ...(feedMessage.entity ?? [])]) {
    const { vehicle } = entity;
    if (!vehicle) continue;
    const vehicleId = getVehicleId(vehicle);
    if (!vehicleId) continue;
    const existing = byVehicleId.get(vehicleId);
    if (!existing || num(vehicle.timestamp) >= num(existing.vehicle?.timestamp)) {
      byVehicleId.set(vehicleId, entity);
    }
  }

  for (const [key, entity] of byVehicleId) {
    if (nowSec - num(entity.vehicle?.timestamp) > FORGET_MS / 1000) byVehicleId.delete(key);
  }

  const entity = Array.from(byVehicleId.values());
  const timestamp = Math.max(num(feedMessage.header?.timestamp), num(lastMerged?.header?.timestamp));

  return {
    header: { ...(feedMessage.header ?? EMPTY_FEED_MESSAGE.header), timestamp },
    entity,
  };
}

function getVehicleId(vehicle: transit_realtime.IVehiclePosition): string {
  return vehicle?.vehicle?.id ?? "";
}

function num(value: unknown): number {
  if (value == null) return 0;
  // protobuf.js may represent 64-bit ints as Long objects.
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}

const json = (body: BodyInit) => new Response(body, { headers: { "Content-Type": "application/json" } });
