import memoryCache from "memory-cache";
import { processShared } from "@/app/lib/process-shared";

/** The server's one memory-cache. Not memory-cache's default export: the build loads that once per server
 *  context (the pollers started by instrumentation.ts, and the route handlers), so every cached build was
 *  made and held twice, and the routes recomputed what the pollers had just cached. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const cache = processShared<memoryCache.CacheClass<string, any>>(
  "shared-cache:v1",
  "cache",
  () => new memoryCache.Cache(),
);

/** A TTL that ends with the Melbourne day (plus a little), for an entry keyed by that day: a 24 h TTL from
 *  build time kept yesterday's copy alive beside today's for most of the next day. */
export function untilDayEnds(now = new Date()): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(now)
      .map((part) => [part.type, Number(part.value)]),
  );
  const elapsed = ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000;
  return Math.max(24 * 3600_000 - elapsed, 0) + DAY_END_GRACE_MS;
}

/** Past midnight, so a request straddling it still finds the day it asked about. */
const DAY_END_GRACE_MS = 10 * 60_000;
