export const dynamic = "force-dynamic";

import { tramDb } from "@/app/lib/tram-db";

// Every trip the fleet ran, from the store — the whole network's day rather than one tram's.
//
// Filtering, sorting and paging all happen in SQL. That isn't premature: a service day is around 7,000
// runs, and the two alternatives are both worse. Sending them all costs a couple of megabytes on every
// keystroke, and rendering them all is 100,000 cells. The store was built so this could be a query.
//
// Nothing here derives anything. The rows were matched by pnpm build:tram-runs, which is a deliberate act
// — a page must not be able to trigger minutes of matching by being opened.

/** Columns a caller may sort by, mapped to SQL. An allowlist because the value goes into the statement:
 *  everything else is a bound parameter, and this is the one thing that can't be. */
const SORTABLE: Record<string, string> = {
  route: "CAST(route_no AS INTEGER), route_no",
  vehicle: "vehicle_no",
  headboard: "tt_headboard",
  headsign: "tt_headsign",
  direction: "up",
  shape: "shape_id",
  gtfsHeadsign: "gtfs_headsign",
  trip: "trip_id",
  via: "via",
  from: "from_at",
  to: "to_at",
  duration: "(to_at - from_at)",
  stops: "stops",
  offSched: "delta_ms",
  outOfOrder: "out_of_order",
  firstStop: "first_stop",
  lastStop: "last_stop",
};

/** Columns a caller may filter on, and how. Same shape of allowlist as SORTABLE and for the same reason:
 *  the column name is the one thing that can't be a bound parameter.
 *
 *  `scale` is for the columns a person thinks about in different units from the ones they are stored in —
 *  minutes rather than milliseconds — so the URL says what you meant. */
const FILTERS: Record<
  string,
  { column: string; kind: "text" | "exact" | "number" | "bool"; scale?: number }
> = {
  route: { column: "route_no", kind: "exact" },
  vehicle: { column: "vehicle_no", kind: "exact" },
  ttHeadboard: { column: "tt_headboard", kind: "text" },
  ttHeadsign: { column: "tt_headsign", kind: "text" },
  direction: { column: "up", kind: "bool" },
  shape: { column: "shape_id", kind: "text" },
  gtfsHeadboard: { column: "gtfs_headboard", kind: "text" },
  gtfsHeadsign: { column: "gtfs_headsign", kind: "text" },
  trip: { column: "trip_id", kind: "text" },
  via: { column: "via", kind: "exact" },
  stops: { column: "stops", kind: "number" },
  duration: { column: "(to_at - from_at)", kind: "number", scale: 60_000 },
  offSched: { column: "delta_ms", kind: "number", scale: 60_000 },
  outOfOrder: { column: "out_of_order", kind: "number" },
  firstStop: { column: "first_stop", kind: "text" },
  lastStop: { column: "last_stop", kind: "text" },
};

const MAX_SIZE = 500;

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const day = params.get("day") ?? "";
  const route = params.get("route") ?? "";
  const vehicle = Number(params.get("vehicle")) || 0;
  const query = (params.get("q") ?? "").trim();
  const matched = params.get("matched") ?? ""; // "", "yes", "no"
  const sort = SORTABLE[params.get("sort") ?? "from"] ?? SORTABLE.from;
  const direction = params.get("dir") === "desc" ? "DESC" : "ASC";
  const size = Math.min(
    MAX_SIZE,
    Math.max(1, Number(params.get("size")) || 100),
  );
  const page = Math.max(0, Number(params.get("page")) || 0);

  const where: string[] = [];
  const args: (string | number)[] = [];
  if (day) {
    where.push("service_day = ?");
    args.push(day);
  }
  if (route) {
    where.push("route_no = ?");
    args.push(route);
  }
  if (vehicle) {
    where.push("vehicle_no = ?");
    args.push(vehicle);
  }
  if (matched === "yes") where.push("trip_id IS NOT NULL");
  if (matched === "no") where.push("trip_id IS NULL");

  // Per-column filters: f_<key> for the ones that take a value, f_<key>_min / _max for ranges. Each one
  // narrows the same query the global search and the day selector do, so they compose.
  for (const [key, spec] of Object.entries(FILTERS)) {
    const value = (params.get(`f_${key}`) ?? "").trim();
    if (value) {
      if (spec.kind === "text") {
        where.push(`${spec.column} LIKE ?`);
        args.push(`%${value}%`);
      } else if (spec.kind === "bool") {
        // The third state is real: a run whose direction nothing stated.
        if (value === "unknown") where.push(`${spec.column} IS NULL`);
        else {
          where.push(`${spec.column} = ?`);
          args.push(value === "inbound" ? 1 : 0);
        }
      } else {
        where.push(`${spec.column} = ?`);
        args.push(value);
      }
    }
    if (spec.kind !== "number") continue;
    for (const [suffix, operator] of [
      ["min", ">="],
      ["max", "<="],
    ] as const) {
      const bound = params.get(`f_${key}_${suffix}`);
      if (bound == null || bound.trim() === "") continue;
      const parsed = Number(bound);
      if (!Number.isFinite(parsed)) continue;
      // A range on a nullable column would silently drop the rows that have nothing to compare, which
      // for `off sched` is every unmatched run — worth excluding deliberately, not by accident.
      where.push(`${spec.column} ${operator} ?`);
      args.push(parsed * (spec.scale ?? 1));
    }
  }
  if (query) {
    // One box across the columns a person actually searches by. LIKE rather than a full-text index: the
    // table is small enough that the scan is cheaper than keeping an index in step.
    //
    // Every placeholder is a plain `?` and the term is bound once per column. Numbering one of them `?1`
    // to bind the term a single time does NOT work: SQLite numbers bare `?` from 1 as well, so `?1`
    // aliases the first filter instead — the search then compared each column against the service day and
    // silently matched nothing.
    const columns = [
      "tt_headboard",
      "tt_headsign",
      "gtfs_headsign",
      "trip_id",
      "shape_id",
      "first_stop",
      "last_stop",
      "CAST(vehicle_no AS TEXT)",
      "route_no",
    ];
    where.push(`(${columns.map((column) => `${column} LIKE ?`).join(" OR ")})`);
    for (let n = 0; n < columns.length; n++) args.push(`%${query}%`);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const bind = args;

  const db = tramDb();
  const total = (
    db.prepare(`SELECT COUNT(*) AS n FROM trip_run ${clause}`).get(...bind) as {
      n: number;
    }
  ).n;
  const rows = db
    .prepare(
      `SELECT vehicle_no AS vehicleNo, route_no AS routeNo, service_day AS serviceDay,
              from_at AS startAt, to_at AS endAt, stops, segments,
              tt_headboard AS ttHeadboard, tt_headsign AS ttHeadsign, up,
              trip_id AS tripId, shape_id AS shapeId,
              gtfs_headboard AS gtfsHeadboard, gtfs_headsign AS destination,
              via, tier, score, delta_ms AS deltaMs,
              first_stop AS firstStop, last_stop AS lastStop, out_of_order AS outOfOrder
         FROM trip_run ${clause}
        ORDER BY ${sort} ${direction}, vehicle_no, from_at
        LIMIT ? OFFSET ?`,
    )
    .all(...bind, size, page * size) as Record<string, unknown>[];

  // What the filters can offer, from the data rather than from a hardcoded list — so a day with no route
  // 30 running doesn't offer route 30.
  const days = db
    .prepare(
      `SELECT service_day AS day, COUNT(*) AS runs FROM trip_run
        WHERE service_day <> '' GROUP BY service_day ORDER BY service_day DESC`,
    )
    .all() as { day: string; runs: number }[];
  const routes = db
    .prepare(
      `SELECT route_no AS route, COUNT(*) AS runs FROM trip_run ${clause}
        GROUP BY route_no ORDER BY CAST(route_no AS INTEGER), route_no`,
    )
    .all(...bind) as { route: string; runs: number }[];
  // What the enum filters can offer, from the data rather than a hardcoded list.
  const vias = db
    .prepare(
      `SELECT via, COUNT(*) AS runs FROM trip_run WHERE via IS NOT NULL
        GROUP BY via ORDER BY runs DESC`,
    )
    .all() as { via: string; runs: number }[];
  const built = db
    .prepare("SELECT MAX(built_at) AS at FROM trip_run")
    .get() as {
    at: number | null;
  };

  return Response.json({
    now: Date.now(),
    builtAt: built.at,
    total,
    page,
    size,
    rows: rows.map((row) => ({
      ...row,
      up: row.up == null ? null : row.up === 1,
    })),
    days,
    routes,
    vias,
  });
}
