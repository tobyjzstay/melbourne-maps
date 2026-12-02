import { processShared } from "@/app/lib/process-shared";
import { getTimestamp } from "@/app/lib/timestamp";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";

/** Node's fetch has no overall timeout (undici waits 300 s for headers, then 300 s per body chunk), and the
 *  pollers reschedule only once a fetch settles, so a stalled upstream froze them for minutes. */
export const GTFSR_TIMEOUT_MS = 10_000;

export type RealtimeFeedConfig = {
  key: string | undefined;
  keyHeader: string;
  url: string;
};

const lastGood = processShared(
  "gtfs-realtime:v1",
  "lastGood",
  () => new Map<string, { at: number; feed: transit_realtime.IFeedMessage }>(),
);

/** One GTFS-R feed, decoded, or null on any failure. With `keepFor`, a failure answers with this feed's last
 *  good message while it is younger than that, so one bad poll doesn't empty what the feed contributes.
 *  `logAs` logs every response's status under that method name. */
export async function fetchRealtimeFeed(
  label: string,
  config: RealtimeFeedConfig,
  { keepFor = 0, logAs }: { keepFor?: number; logAs?: string } = {},
): Promise<transit_realtime.IFeedMessage | null> {
  try {
    const response = await fetch(config.url, {
      cache: "no-store",
      headers: config.key ? { [config.keyHeader]: config.key } : {},
      signal: AbortSignal.timeout(GTFSR_TIMEOUT_MS),
    });
    if (logAs) console.info(getTimestamp(), logAs, response.status, config.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const feed = transit_realtime.FeedMessage.decode(
      new Uint8Array(await response.arrayBuffer()),
    );
    if (keepFor > 0) lastGood.set(config.url, { at: Date.now(), feed });
    return feed;
  } catch (error) {
    const kept = lastGood.get(config.url);
    const usable = kept && Date.now() - kept.at < keepFor ? kept : null;
    console.error(
      getTimestamp(),
      `${label} fetch failed${usable ? `; serving the ${Math.round((Date.now() - usable.at) / 1000)} s old copy` : ""}`,
      config.url,
      (error as Error).message ?? error,
    );
    return usable?.feed ?? null;
  }
}
