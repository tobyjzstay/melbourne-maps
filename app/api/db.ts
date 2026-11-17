import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "./gtfs-data";

// ─── SQLite (lazy, read-only singleton) ────────────────────────────────────────
// Cached on globalThis so it survives Next dev's module hot-reloads — otherwise
// editing this file re-evaluates the module, re-opens the handle, and leaks/breaks
// the native node:sqlite connection (every DB route then 500s until a restart).
//
// This module exists to keep node:sqlite out of util.ts. Turbopack cannot
// hot-reload a module that imports a Node builtin external, so editing one 500s
// every route downstream of it until the dev server is restarted. util.ts is
// edited constantly and sits under ~50 routes, so the import lives here instead,
// in a file that almost never changes.
//
// Other modules (tram-sweep.ts, tram-index.ts, gtfs-layers.ts, gtfs-archive.ts,
// lib/tram-db.ts, lib/live-trams.ts) still open their own connections and carry
// the same hazard; routing them through here would extend the fix.
const dbHolder = globalThis as unknown as { __gtfsDb?: DatabaseSync };

export function getDb(): DatabaseSync {
  dbHolder.__gtfsDb ??= new DatabaseSync(DB_PATH, { readOnly: true });
  return dbHolder.__gtfsDb;
}
