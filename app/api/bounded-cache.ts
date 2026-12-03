import { registerCache } from "@/app/api/memory-report";
import { cache } from "@/app/api/shared-cache";
import { processShared } from "@/app/lib/process-shared";

// Insertion-ordered keys per family, oldest first.
const families = processShared(
  "bounded-cache:v1",
  "families",
  () => new Map<string, string[]>(),
);

/** cache.put for a family of keys a client chooses (a mode set, a route-id list): past `max` entries the
 *  family's oldest is dropped, so varying a query can't grow memory without bound. */
export function putBounded<T>(
  family: string,
  key: string,
  value: T,
  ttlMs: number,
  max: number,
): T {
  const keys = (families.get(family) ?? []).filter(
    (existing) => existing !== key,
  );
  keys.push(key);
  while (keys.length > max) cache.del(keys.shift()!);
  families.set(family, keys);
  cache.put(key, value, ttlMs);
  return value;
}

// Sizes for /api/debug/memory.
registerCache("bounded-cache", cache);
