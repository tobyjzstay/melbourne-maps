import { getHeapStatistics } from "node:v8";
import { processShared } from "@/app/lib/process-shared";

type CacheLike = {
  get: (key: string) => unknown;
  keys: () => string[];
};
type Sized = { size: number };

// Every memory-cache instance and long-lived map, by owner. Instances are compared by identity: the
// production build bundles memory-cache into many chunks, and this is how to see which modules share one.
const registry = processShared("memory-report:v1", "registry", () => ({
  caches: new Map<CacheLike, Set<string>>(),
  maps: new Map<string, Set<Sized>>(),
}));

export function registerCache(owner: string, cache: CacheLike): void {
  let owners = registry.caches.get(cache);
  if (!owners) registry.caches.set(cache, (owners = new Set()));
  owners.add(owner);
}

export function registerMap(owner: string, map: Sized): void {
  let maps = registry.maps.get(owner);
  if (!maps) registry.maps.set(owner, (maps = new Set()));
  maps.add(map);
}

/** A cache key's family: its name and version, without the day, ids or query parts that follow. */
const familyOf = (key: string) =>
  key
    .split(":")
    .filter((part) => !/\d{6,}|,|\|/.test(part))
    .slice(0, 3)
    .join(":");

function bytesOf(value: unknown): number {
  if (Buffer.isBuffer(value)) return value.length;
  if (typeof value === "string") return value.length * 2;
  return 0;
}

const mb = (bytes: number) => Math.round((bytes / 1e6) * 10) / 10;

export function memoryReport() {
  const usage = process.memoryUsage();
  const heap = getHeapStatistics();
  const caches = [...registry.caches].map(([cache, owners]) => {
    const families = new Map<string, { bytes: number; keys: number }>();
    let bytes = 0;
    const keys = cache.keys();
    for (const key of keys) {
      const size = bytesOf(cache.get(key));
      bytes += size;
      const family = familyOf(key);
      const entry = families.get(family) ?? { bytes: 0, keys: 0 };
      entry.bytes += size;
      entry.keys++;
      families.set(family, entry);
    }
    return {
      owners: [...owners].sort(),
      keys: keys.length,
      bufferMb: mb(bytes),
      families: Object.fromEntries(
        [...families]
          .sort((a, b) => b[1].bytes - a[1].bytes || b[1].keys - a[1].keys)
          .map(([family, entry]) => [
            family,
            `${entry.keys} keys, ${mb(entry.bytes)} MB in buffers`,
          ]),
      ),
    };
  });
  return {
    uptimeMin: Math.round(process.uptime() / 60),
    rssMb: mb(usage.rss),
    heapUsedMb: mb(usage.heapUsed),
    heapTotalMb: mb(usage.heapTotal),
    externalMb: mb(usage.external),
    arrayBuffersMb: mb(usage.arrayBuffers),
    heapLimitMb: mb(heap.heap_size_limit),
    cacheInstances: caches.length,
    caches: caches.sort((a, b) => b.bufferMb - a.bufferMb || b.keys - a.keys),
    maps: Object.fromEntries(
      [...registry.maps].map(([owner, maps]) => [
        owner,
        [...maps].map((map) => map.size),
      ]),
    ),
  };
}
