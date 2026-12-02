import { processShared } from "@/app/lib/process-shared";

// TramTracker calls a client can trigger share one token bucket: its firewall blocks a source after a burst
// (see ashx.ts), and a block blinds the sweep for every viewer. The sweep's own calls aren't charged; they
// are already paced. Over budget, a caller serves what it already has instead of asking upstream.
const CAPACITY = 20;
const REFILL_PER_SECOND = 2;

const bucket = processShared("tramtracker-budget:v1", "bucket", () => ({
  at: Date.now(),
  tokens: CAPACITY,
}));

/** Spends `cost` upstream calls if the budget has them. */
export function takeRequestBudget(cost = 1): boolean {
  const now = Date.now();
  bucket.tokens = Math.min(
    CAPACITY,
    bucket.tokens + ((now - bucket.at) / 1000) * REFILL_PER_SECOND,
  );
  bucket.at = now;
  if (bucket.tokens < cost) return false;
  bucket.tokens -= cost;
  return true;
}

const inflight = processShared(
  "tramtracker-budget:v1",
  "inflight",
  () => new Map<string, Promise<unknown>>(),
);

/** One upstream answer for concurrent identical requests. */
export function once<T>(key: string, build: () => Promise<T>): Promise<T> {
  const pending = inflight.get(key) as Promise<T> | undefined;
  if (pending) return pending;
  const started = build().finally(() => inflight.delete(key));
  inflight.set(key, started);
  return started;
}
