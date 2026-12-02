import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./gtfs-data";

// ─── SQLite (lazy, read-only singleton) ────────────────────────────────────────
// Cached on globalThis so it survives Next dev's hot-reloads; re-opening
// leaks/breaks the native connection and every DB route 500s until a restart.
//
// Lives here to keep node:sqlite out of util.ts: Turbopack cannot hot-reload a
// module that imports a Node builtin external, so editing one 500s every route
// downstream until restart. tram-index.ts, gtfs-archive.ts, lib/tram-db.ts and
// lib/live-trams.ts still open their own connections and carry the same hazard.
const dbHolder = globalThis as unknown as { __gtfsDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  dbHolder.__gtfsDb ??= new DatabaseSync(DB_PATH, { readOnly: true });
  return dbHolder.__gtfsDb;
}
