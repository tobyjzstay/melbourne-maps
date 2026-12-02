import { getTimestamp } from "./timestamp";

/** Run `fn` on a loop, forever, so a source stays current without a client asking for it. Each source
 *  owns its loop and interval; there is no central scheduler, since only the module that knows when its
 *  data goes stale can say how often to refresh it.
 *
 *  · Idempotent per `key`: dev reloads re-run instrumentation, and a second loop would double every
 *    upstream bill.
 *  · Unref'd, so a warm loop never keeps a process alive.
 *  · Scheduled from the end of each run, so a slow cycle delays the next rather than stacking timers.
 *  · A throw is logged and swallowed; the cache keeps what it had.
 */
export function pollForever(
  key: string,
  everyMs: number,
  fn: () => Promise<unknown>,
  firstRunMs = 0,
): void {
  const started = globalThis as typeof globalThis & {
    __polling?: Set<string>;
  };
  started.__polling ??= new Set();
  if (started.__polling.has(key)) return;
  started.__polling.add(key);

  const tick = async () => {
    try {
      await fn();
    } catch (error) {
      console.warn(getTimestamp(), `${key}: refresh failed.`, error);
    }
    const timer = setTimeout(tick, everyMs) as { unref?: () => void };
    timer.unref?.();
  };
  const first = setTimeout(tick, firstRunMs) as { unref?: () => void };
  first.unref?.();
}
