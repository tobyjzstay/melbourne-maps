import { getTimestamp } from "./timestamp";

/** Run `fn` on a loop, forever, so a source stays current without a client asking for it.
 *
 *  The primitive only — each source starts its OWN loop and owns its own interval (see startPolling in
 *  the vehicle-positions feed, which predates this and reads the same way). There is deliberately no
 *  central scheduler: a module that knows when its data goes stale is the only one that can say how
 *  often to refresh it, and a list of everything-that-needs-warming elsewhere is a list that goes out of
 *  date the moment a source is added.
 *
 *  · IDEMPOTENT per `key`, because dev reloads re-run instrumentation and a second loop would double
 *    every upstream bill.
 *  · UNREF'D, so a warm loop is never the reason a process refuses to exit.
 *  · Scheduled from the END of each run, so a slow cycle delays the next rather than stacking timers.
 *  · A throw is logged and swallowed: the cache keeps whatever it had, and the next tick tries again.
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
