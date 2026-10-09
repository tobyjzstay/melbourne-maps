import { createHash } from "node:crypto";

/**
 * A keyed store of "what this answer was, and when it last changed", with enough history to answer a
 * client's cursor with a patch instead of the whole thing.
 *
 * This is the machinery behind /api/sync's sections, factored out because /api/vehicles needs exactly
 * the same thing under a different idea of what a key is: sync has a fixed registry of named sections,
 * vehicles has one key per subscribed feed or route. The part that is identical is all of it —
 * hash to detect change, hold the cursor still when nothing moved, keep a bounded window of past
 * states so a cursor can be resolved.
 *
 * WHAT IS *NOT* HERE: when to rebuild. Sync rebuilds a section when its TTL expires; vehicles records
 * a new snapshot on the poll beat. That is the callers' business, and folding it in would mean a
 * store that both caches and schedules.
 */

/** One recorded state: the data, the instant it last CHANGED, and the hash that decided that. */
export type Held<T> = {
  /** Server clock, milliseconds. This is the client's cursor. */
  changedAt: number;
  data: T;
  hash: string;
};

export type CursorStore<T> = {
  /** The newest state for a key, if any. */
  current(key: string): Held<T> | undefined;
  /** Drop a key and its history — for a dynamic key nothing is subscribed to any more. */
  forget(key: string): void;
  /** Every key currently held, oldest-recorded first. */
  keys(): string[];
  /** Record what a key's answer is NOW. Returns the held state, whose `changedAt` is unchanged when
   *  the answer is the same as last time. */
  record(key: string, data: T, now?: number): Held<T>;
  /** When `record` was last called for a key — distinct from `changedAt`, which only moves when the
   *  answer does. This is what a TTL is measured against. */
  recordedAt(key: string): number | undefined;
  /** The state a cursor names, or undefined when it has fallen out of the window (or was never ours,
   *  e.g. it came from a previous process). Undefined means "send the whole thing". */
  stateAt(key: string, cursor: number): Held<T> | undefined;
};

/** Short content hash. Never on the wire: it is only how the store tells a re-record that changed
 *  something from the far more common one that did not. */
function hashOf(value: unknown): string {
  return createHash("sha1")
    .update(JSON.stringify(value))
    .digest("base64url")
    .slice(0, 10);
}

type Entry<T> = {
  current: Held<T>;
  /** Past states, oldest first. */
  history: Held<T>[];
  recordedAt: number;
};

/**
 * @param history How many past states to keep per key. Bounded deliberately: a client polling on the
 *   usual beat is one or two states behind, and one that has been asleep — or is talking to a server
 *   restarted since — falls off the end and is sent the whole answer, which is correct rather than a
 *   failure. Size it against the caller's beat, not against how long a client might be away.
 * @param maxKeys How many keys to hold before evicting the least recently recorded. Only matters for
 *   a caller whose keys are open-ended (a route id per subscription); eviction costs a client one
 *   full send, which is the same fallback as falling out of the history window.
 */
export function createCursorStore<T>({
  history = 24,
  maxKeys = Number.POSITIVE_INFINITY,
}: { history?: number; maxKeys?: number } = {}): CursorStore<T> {
  // Insertion-ordered, and `record` re-inserts, so the first key is always the least recently
  // recorded one — which is the eviction order we want without a second structure.
  const held = new Map<string, Entry<T>>();

  return {
    current: (key) => held.get(key)?.current,
    forget: (key) => void held.delete(key),
    keys: () => [...held.keys()],

    record(key, data, now = Date.now()) {
      const previous = held.get(key);
      const hash = hashOf(data);
      // The cursor moves only when the DATA does: a re-record that produced the same answer leaves
      // every client's copy valid, which for a slow-moving key is almost every re-record.
      const current: Held<T> =
        previous && previous.current.hash === hash
          ? previous.current
          : { changedAt: now, data, hash };
      const nextHistory =
        previous && previous.current !== current
          ? [...previous.history, previous.current].slice(-history)
          : (previous?.history ?? []);
      // Delete first so the re-insert moves the key to the end of the iteration order.
      held.delete(key);
      held.set(key, { current, history: nextHistory, recordedAt: now });
      // At most one over, since we only ever add one at a time.
      if (held.size > maxKeys) {
        const oldest = held.keys().next();
        if (!oldest.done) held.delete(oldest.value);
      }
      return current;
    },

    recordedAt: (key) => held.get(key)?.recordedAt,

    stateAt(key, cursor) {
      const entry = held.get(key);
      if (!entry) return undefined;
      if (entry.current.changedAt === cursor) return entry.current;
      return entry.history.find((state) => state.changedAt === cursor);
    },
  };
}
