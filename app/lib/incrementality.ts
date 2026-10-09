import { transit_realtime } from "gtfs-realtime-bindings";

const { Incrementality } = transit_realtime.FeedHeader;

/**
 * Whether a response replaces what the client holds or is applied to it.
 *
 * GTFS-R's own `FeedHeader.incrementality` rather than a string union of our own, because our feeds
 * answer the same question the upstream one does and there is no value in a second vocabulary for it.
 *
 * It is a NUMERIC enum, so it is 0 or 1 everywhere: in the JSON body, and in the query string a
 * client states its preference with (`?incrementality=1`). Spelling the query string by enum NAME was
 * tried and reverted — it put two spellings of one value on the same wire, which is the thing
 * adopting the feed's own type was meant to stop. Neither side may compare it against a string.
 */
export type Incrementality = transit_realtime.FeedHeader.Incrementality;

/**
 * Read the client's preference off a query string.
 *
 * Anything that is not exactly DIFFERENTIAL — absent, empty, a name, a number we do not define — is
 * FULL_DATASET, which is the answer that is always safe: a client that gets the whole thing when it
 * asked for a patch has wasted bandwidth, where the reverse leaves it applying a patch to something
 * it does not have.
 */
export function parseIncrementality(raw: string | null | undefined) {
  return Number(raw) === Incrementality.DIFFERENTIAL
    ? Incrementality.DIFFERENTIAL
    : Incrementality.FULL_DATASET;
}
