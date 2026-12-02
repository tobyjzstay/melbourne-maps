import type { DatabaseSync } from "node:sqlite";

/** What a built feed must hold before it may replace the live one. */
export type FeedSummary = {
  /** Calendar services running on `today`. */
  activeToday: number;
  /** The last date any service runs (YYYYMMDD). */
  endDate: string;
  routes: number;
  shapes: number;
  stops: number;
  trips: number;
};

// Floors well under the Victorian feed (1,089 routes, 389k trips, 31k stops, 15.7k shapes on 17 Nov 2026):
// they catch an empty or truncated build, not a real change in service.
const FLOORS = { routes: 500, shapes: 5_000, stops: 10_000, trips: 100_000 };
/** A new feed may shrink, but not by more than this against the one it replaces. */
const MIN_SHARE_OF_CURRENT = 0.8;

/** YYYYMMDD and Monday-first weekday (0-6) of an instant in Melbourne. */
export function melbourneDay(at = new Date()): {
  date: string;
  weekday: number;
} {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
    })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  return {
    date: `${parts.year}${parts.month}${parts.day}`,
    weekday: weekdays.indexOf(parts.weekday),
  };
}

export function summariseFeed(db: DatabaseSync, at = new Date()): FeedSummary {
  const count = (table: string) =>
    (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  const { date, weekday } = melbourneDay(at);
  const active = db
    .prepare(
      `SELECT COUNT(*) AS n FROM calendar
        WHERE start_date <= ? AND end_date >= ? AND (days & ?) != 0`,
    )
    .get(date, date, 1 << weekday) as { n: number };
  const end = db.prepare("SELECT MAX(end_date) AS d FROM calendar").get() as {
    d: string | null;
  };
  return {
    activeToday: active.n,
    endDate: end.d ?? "",
    routes: count("routes"),
    shapes: count("shapes"),
    stops: count("stops"),
    trips: count("trips"),
  };
}

/** Why `next` may not replace `current`; empty when it may. */
export function feedProblems(
  next: FeedSummary,
  current: FeedSummary | null,
  today: string,
): string[] {
  const problems: string[] = [];
  for (const table of Object.keys(FLOORS) as (keyof typeof FLOORS)[]) {
    if (next[table] < FLOORS[table])
      problems.push(
        `${table}: ${next[table]}, under the floor of ${FLOORS[table]}`,
      );
    else if (current && next[table] < current[table] * MIN_SHARE_OF_CURRENT)
      problems.push(
        `${table}: ${next[table]}, under ${MIN_SHARE_OF_CURRENT * 100}% of the live feed's ${current[table]}`,
      );
  }
  if (next.activeToday === 0) problems.push("no calendar service runs today");
  if (!next.endDate || next.endDate < today)
    problems.push(
      `every service has ended (last date ${next.endDate || "none"})`,
    );
  return problems;
}
