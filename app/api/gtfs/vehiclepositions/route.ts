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
let pending: Promise<string> | null = null;

interface FeedConfig {
  url: string;
  key: string | undefined;
  keyHeader: string;
}

function getFeedConfigs(): FeedConfig[] {
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const defaultKey = process.env.PTV_GTFSR_KEY;

  const definitions = [
    { urlEnv: "PTV_GTFSR_VEHICLEPOSITIONS_URL", keyEnv: "PTV_GTFSR_KEY" },
    { urlEnv: "PTV_GTFSR_METRO_VEHICLEPOSITIONS_URL", keyEnv: "PTV_GTFSR_METRO_KEY" },
    { urlEnv: "PTV_GTFSR_BUS_VEHICLEPOSITIONS_URL", keyEnv: "PTV_GTFSR_BUS_KEY" },
    { urlEnv: "PTV_GTFSR_REGIONAL_VEHICLEPOSITIONS_URL", keyEnv: "PTV_GTFSR_REGIONAL_KEY" },
  ];

  return definitions
    .map(({ urlEnv, keyEnv }) => ({
      url: process.env[urlEnv],
      key: process.env[keyEnv] ?? defaultKey,
      keyHeader,
    }))
    .filter((f): f is FeedConfig => !!f.url);
}

async function fetchFeed(config: FeedConfig, method: string): Promise<transit_realtime.IFeedMessage> {
  try {
    const response = await fetch(config.url, {
      cache: "no-store",
      headers: config.key ? { [config.keyHeader]: config.key } : {},
    });
    console.info(getTimestamp(), method, response.status, config.url);
    if (!response.ok) return EMPTY_FEED_MESSAGE;
    const buffer = new Uint8Array(await response.arrayBuffer());
    return transit_realtime.FeedMessage.decode(buffer);
  } catch (error) {
    console.error(getTimestamp(), "Failed to read GTFS-R feed.", config.url, error);
    return EMPTY_FEED_MESSAGE;
  }
}

export async function GET(request: Request) {
  const cacheKey = getKey(request.url);
  const cached = cache.get(cacheKey);
  if (cached) return json(cached);

  const feeds = getFeedConfigs();

  if (feeds.length === 0) {
    console.error(getTimestamp(), "No GTFS-R vehicle position URLs configured.");
    return json(JSON.stringify(merge(EMPTY_FEED_MESSAGE)));
  }

  // Coalesce concurrent requests onto one upstream fetch. `pending` holds the
  // body STRING (not a Response) — a Response body can only be read once, so
  // sharing a Response object across callers 500s all but the first.
  if (!pending) {
    pending = (async () => {
      try {
        const results = await Promise.all(feeds.map((f) => fetchFeed(f, request.method)));

        const combined: transit_realtime.IFeedMessage = {
          header: {
            gtfsRealtimeVersion: "2.0",
            timestamp: Math.max(...results.map((f) => num(f.header?.timestamp))),
          },
          entity: results.flatMap((f) => f.entity ?? []),
        };

        lastMerged = merge(combined);
        const body = JSON.stringify(lastMerged);
        cache.put(cacheKey, body, CACHE_MS);
        return body;
      } catch (error) {
        console.error(getTimestamp(), "Failed to read GTFS-R feeds.", error);
        return JSON.stringify(merge(EMPTY_FEED_MESSAGE));
      } finally {
        pending = null;
      }
    })();
  }

  return json(await pending);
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
