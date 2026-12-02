export const dynamic = "force-dynamic";

import { tramDbReadOnly } from "@/app/lib/tram-db";

// A read-only window onto the store, for one-off questions no page has been built for.
//
// The connection is opened read-only, so SQLite refuses any write that gets past the statement check
// (verified: `attempt to write a readonly database`). The check only gives a clearer message.

const MAX_ROWS = 1000;
const db = tramDbReadOnly;

export async function GET(request: Request) {
  const query = (new URL(request.url).searchParams.get("q") ?? "").trim();

  const tables = (
    db()
      .prepare(
        `SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name`,
      )
      .all() as { name: string }[]
  ).map((table) => ({
    name: table.name,
    rows: (
      db().prepare(`SELECT COUNT(*) AS n FROM "${table.name}"`).get() as {
        n: number;
      }
    ).n,
    columns: (
      db().prepare(`PRAGMA table_info("${table.name}")`).all() as {
        name: string;
        type: string;
      }[]
    ).map((column) => `${column.name} ${column.type.toLowerCase()}`),
  }));

  if (!query) return Response.json({ tables, columns: [], rows: [] });

  const first = query
    .replace(/^\s*(--[^\n]*\n\s*)*/, "")
    .slice(0, 6)
    .toUpperCase();
  if (
    first !== "SELECT" &&
    first !== "WITH  ".slice(0, 6) &&
    !first.startsWith("WITH")
  )
    return Response.json(
      { tables, error: "Only SELECT and WITH are allowed here." },
      { status: 400 },
    );

  try {
    const started = Date.now();
    // Wrapped rather than trusting the caller's LIMIT: a stray `SELECT * FROM call` is 265,000 rows.
    const rows = db()
      .prepare(
        `SELECT * FROM (${query.replace(/;\s*$/, "")}) LIMIT ${MAX_ROWS}`,
      )
      .all() as Record<string, unknown>[];
    return Response.json({
      tables,
      columns: rows.length ? Object.keys(rows[0]) : [],
      rows,
      truncated: rows.length === MAX_ROWS,
      ms: Date.now() - started,
    });
  } catch (error) {
    return Response.json(
      { tables, error: String(error).replace(/^Error:\s*/, "") },
      { status: 400 },
    );
  }
}
