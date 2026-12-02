import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { processShared } from "@/app/lib/process-shared";
import { getTimestamp } from "@/app/lib/timestamp";
import { DB_PATH } from "./gtfs-data";

// ─── SQLite (lazy, read-only, one per process) ─────────────────────────────────
// Cached on globalThis so it survives Next dev's hot-reloads; re-opening
// leaks/breaks the native connection and every DB route 500s until a restart.
//
// Lives here to keep node:sqlite out of util.ts: Turbopack cannot hot-reload a
// module that imports a Node builtin external, so editing one 500s every route
// downstream until restart. tram-index.ts, gtfs-archive.ts, lib/tram-db.ts and
// lib/live-trams.ts still open their own connections and carry the same hazard.
//
// A new feed arrives as a new file renamed over DB_PATH (scripts/refresh-gtfs.ts), so the open handle
// keeps reading the old one until a check sees the path's identity change.

/** How often the path is stat'd for a new file. */
const CHECK_EVERY_MS = 30_000;
/** How long the replaced handle stays open, for a query that started on it (an iterate across awaits). */
const CLOSE_AFTER_MS = 120_000;

type Live = { checkedAt: number; db: DatabaseSync; identity: string | null };
const holder = globalThis as unknown as {
  __gtfsDb?: DatabaseSync;
  __gtfsLive?: Live;
};

/** Run once a new feed is live, in every module copy that registered, so each drops what it derived. */
const feedChangeHooks = processShared(
  "gtfs-feed:v1",
  "hooks",
  () => new Set<() => void>(),
);

export function onFeedChange(hook: () => void): void {
  feedChangeHooks.add(hook);
}

function identityOf(path: string): string | null {
  try {
    const info = statSync(path);
    return `${info.ino}:${info.size}:${info.mtimeMs}`;
  } catch {
    return null;
  }
}

export function getDb(): DatabaseSync {
  let live = holder.__gtfsLive;
  if (!live) {
    // Adopts a handle opened by an older copy of this module (dev hot reload) rather than leaking it.
    const db = holder.__gtfsDb ?? new DatabaseSync(DB_PATH, { readOnly: true });
    live = holder.__gtfsLive = {
      db,
      identity: identityOf(DB_PATH),
      checkedAt: Date.now(),
    };
    holder.__gtfsDb = db;
  }
  if (Date.now() - live.checkedAt >= CHECK_EVERY_MS) checkForNewFeed();
  return live.db;
}

/** Opens the file at DB_PATH if it isn't the one in use, and tells every hook. True if it switched. */
export function checkForNewFeed(): boolean {
  const live = holder.__gtfsLive;
  if (!live) return false;
  live.checkedAt = Date.now();
  const identity = identityOf(DB_PATH);
  if (!identity || identity === live.identity) return false;
  let next: DatabaseSync;
  try {
    next = new DatabaseSync(DB_PATH, { readOnly: true });
  } catch (error) {
    console.error(
      getTimestamp(),
      "GTFS: new database won't open; keeping the old one",
      error,
    );
    return false;
  }
  const previous = live.db;
  live.db = holder.__gtfsDb = next;
  live.identity = identity;
  setTimeout(() => {
    try {
      previous.close();
    } catch {
      /* already closed */
    }
  }, CLOSE_AFTER_MS).unref?.();
  console.info(getTimestamp(), "GTFS: switched to the new database");
  for (const hook of feedChangeHooks) {
    try {
      hook();
    } catch (error) {
      console.error(getTimestamp(), "GTFS: a feed-change hook failed", error);
    }
  }
  return true;
}
