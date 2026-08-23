import {
  PtvDirection,
  PtvPatternResponse,
  PtvRoute,
  PtvStop,
  RunPattern,
  RunStop,
} from "@/types/runpattern";
import cache from "memory-cache";
import { PTV_TRAM_ROUTE_TYPE, ptvGet } from "./ptv";

// ─── Timezone helpers ──────────────────────────────────────────────────────
// GTFS-R run times are Melbourne wall-clock (and may exceed 24h for
// after-midnight runs). PTV returns UTC. We convert in both directions with
// Intl so DST is handled without a date library.

const MELB = "Australia/Melbourne";

/** Minutes Melbourne is ahead of UTC at the given instant. */
function melbOffsetMinutes(date: Date): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: MELB,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(
    dtf.formatToParts(date).map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(
    +p.year,
    +p.month - 1,
    +p.day,
    p.hour === "24" ? 0 : +p.hour,
    +p.minute,
    +p.second,
  );
  return (asUtc - date.getTime()) / 60000;
}

/** "HH:MM" in Melbourne local time for a UTC ISO string. */
function melbHM(utcIso: string): string {
  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: MELB,
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(utcIso));
  return hm === "24:00" ? "00:00" : hm;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Melbourne wall-clock (YYYYMMDD + HH:MM[:SS], >24h ok) → UTC instant + normalised HH:MM. */
function melbLocalToUtc(
  dateStr: string,
  timeStr: string,
): { utc: Date; hm: string } {
  const y = +dateStr.slice(0, 4);
  const mo = +dateStr.slice(4, 6);
  const d = +dateStr.slice(6, 8);
  const [hh, mm, ss] = timeStr.split(":").map(Number);
  const extraDays = Math.floor(hh / 24);
  const h = hh % 24;
  const guess = Date.UTC(y, mo - 1, d + extraDays, h, mm, ss || 0);
  const off = melbOffsetMinutes(new Date(guess));
  return { utc: new Date(guess - off * 60000), hm: `${pad(h)}:${pad(mm)}` };
}

// ─── Cached static lookups ─────────────────────────────────────────────────
// Routes/directions/stops change rarely; cache for a day to keep the bridge to
// a couple of live calls (departures + pattern) per request.
const DAY = 86_400_000;

async function getRoutesForMode(ptvRouteType: number): Promise<PtvRoute[]> {
  const key = `ptv:routes:${ptvRouteType}`;
  const hit = cache.get(key) as PtvRoute[] | null;
  if (hit) return hit;
  const data = await ptvGet<{ routes: PtvRoute[] }>(
    `/v3/routes?route_types=${ptvRouteType}`,
  );
  cache.put(key, data.routes, DAY);
  return data.routes;
}

async function getDirections(routeId: number): Promise<PtvDirection[]> {
  const key = `ptv:dirs:${routeId}`;
  const hit = cache.get(key) as PtvDirection[] | null;
  if (hit) return hit;
  const data = await ptvGet<{ directions: PtvDirection[] }>(
    `/v3/directions/route/${routeId}`,
  );
  cache.put(key, data.directions, DAY);
  return data.directions;
}

async function getOriginStop(
  routeId: number,
  directionId: number,
  ptvRouteType: number,
): Promise<PtvStop | null> {
  const key = `ptv:origin:${routeId}:${directionId}:${ptvRouteType}`;
  const hit = cache.get(key) as PtvStop | null;
  if (hit) return hit;
  const data = await ptvGet<{ stops: PtvStop[] }>(
    `/v3/stops/route/${routeId}/route_type/${ptvRouteType}?direction_id=${directionId}`,
  );
  const ordered = (data.stops ?? [])
    .slice()
    .sort((a, b) => a.stop_sequence - b.stop_sequence);
  const origin = ordered.find((s) => s.stop_sequence > 0) ?? ordered[0] ?? null;
  if (origin) cache.put(key, origin, DAY);
  return origin;
}

// ─── Bridge ────────────────────────────────────────────────────────────────

/**
 * Resolve a live tram (GTFS-R route number + headsign + run start) to its PTV
 * Timetable run stopping pattern with scheduled + real-time departures.
 *
 * The GTFS-R trip_id doesn't map to a Timetable run_ref, so we bridge on:
 * route number → direction (by headsign) → origin stop → the departure at the
 * run's start time (queried with date_utc so past starts are still returned) →
 * run_ref → pattern. The start time is a strong key, so the match is unique.
 */
export async function resolveRunPattern(params: {
  routeNumber: string;
  headsign: string;
  startDate: string;
  startTime: string;
  ptvRouteType?: number;
  // The GTFS trip's own origin as a PTV stop id. Preferred over PTV's canonical direction origin for the
  // start-time match: a City Loop metro run's PTV origin (e.g. Southern Cross) isn't where the GTFS trip
  // starts (Flinders St), so matching at the canonical origin missed ~half of metro runs.
  originPtvId?: number | null;
}): Promise<RunPattern | null> {
  const {
    routeNumber,
    headsign,
    startDate,
    startTime,
    ptvRouteType = PTV_TRAM_ROUTE_TYPE,
    originPtvId = null,
  } = params;

  // Trams/buses match on route_number ("19", "109"); V/Line lines have no number in
  // the PTV feed, so their GTFS short_name (the line name, e.g. "Geelong") matches
  // the PTV route_name instead. Try number first, then name (exact → prefix).
  const routes = await getRoutesForMode(ptvRouteType);
  const want = routeNumber.trim().toLowerCase();
  const byName = (pred: (name: string) => boolean) =>
    routes.find((r) => pred((r.route_name ?? "").trim().toLowerCase()));
  const route =
    routes.find((r) => r.route_number === routeNumber) ??
    byName((n) => n === want) ??
    byName((n) => n.startsWith(want));
  if (!route) return null;

  const directions = await getDirections(route.route_id);
  // Prefer the direction whose name matches the headsign; fall back to scanning
  // all directions (headsigns and direction names don't always match exactly).
  const preferred = directions.filter(
    (d) => d.direction_name.trim() === headsign.trim(),
  );
  const candidates = preferred.length > 0 ? preferred : directions;

  const { utc, hm } = melbLocalToUtc(startDate, startTime);
  const target = utc.getTime();
  // Query a few minutes before the start so the origin departure is included.
  const dateUtc = new Date(target - 10 * 60_000).toISOString();
  // A run departs the origin at the same wall-clock time every day, so matching on
  // HH:MM alone can bind to the wrong day. Match the origin departure closest to the
  // expected instant and reject any that's a different day (≥ 6h skew); keep its
  // scheduled instant to realign the pattern below.
  const MAX_SKEW_MS = 6 * 3_600_000;

  let runRef: string | null = null;
  let originScheduledUtc: string | null = null;
  for (const dir of candidates) {
    // Match the origin departure at the GTFS trip's own first stop (aligns with startTime); fall back to
    // PTV's canonical direction origin when we don't have the GTFS stop (V/Line live-only trips).
    const originStopId =
      originPtvId ??
      (await getOriginStop(route.route_id, dir.direction_id, ptvRouteType))
        ?.stop_id;
    if (originStopId == null) continue;
    const deps = await ptvGet<{ departures: PtvPatternResponse["departures"] }>(
      `/v3/departures/route_type/${ptvRouteType}/stop/${originStopId}` +
        `/route/${route.route_id}?direction_id=${dir.direction_id}` +
        `&date_utc=${encodeURIComponent(dateUtc)}&max_results=10&expand=Run`,
    );
    const hit = (deps.departures ?? [])
      .filter(
        (x) =>
          x.scheduled_departure_utc && melbHM(x.scheduled_departure_utc) === hm,
      )
      .map((x) => ({
        x,
        skew: Math.abs(Date.parse(x.scheduled_departure_utc!) - target),
      }))
      .filter((c) => c.skew <= MAX_SKEW_MS)
      .sort((a, b) => a.skew - b.skew)[0]?.x;
    if (hit) {
      runRef = hit.run_ref;
      originScheduledUtc = hit.scheduled_departure_utc ?? null;
      break;
    }
  }
  if (!runRef) return null;

  const pattern = await ptvGet<PtvPatternResponse>(
    `/v3/pattern/run/${encodeURIComponent(runRef)}/route_type/${ptvRouteType}` +
      `?expand=Stop&expand=Departure`,
  );

  const sortedDeps = (pattern.departures ?? [])
    .slice()
    .sort((a, b) => a.departure_sequence - b.departure_sequence);
  // PTV's pattern/run endpoint (unlike departures) isn't date-aware: it returns the
  // run's *next* occurrence, so a run viewed after it has finished comes back a whole
  // day (or more) ahead — every stop's scheduled time lands in the future and the
  // timeline's "closest to now" logic snaps to the first stop. Realign the pattern to
  // the day we asked for by shifting every time by the origin's known offset.
  const patternOrigin = sortedDeps[0]?.scheduled_departure_utc;
  const shiftMs =
    originScheduledUtc && patternOrigin
      ? Date.parse(patternOrigin) - Date.parse(originScheduledUtc)
      : 0;
  const realign = (iso: string | null | undefined): string | null =>
    iso
      ? shiftMs
        ? new Date(Date.parse(iso) - shiftMs).toISOString()
        : iso
      : null;

  const stops: RunStop[] = sortedDeps.map((d) => {
    const s = pattern.stops?.[d.stop_id];
    return {
      sequence: d.departure_sequence,
      stopId: d.stop_id,
      stopName: s?.stop_name ?? String(d.stop_id),
      lat: s?.stop_latitude ?? null,
      lon: s?.stop_longitude ?? null,
      scheduled: realign(d.scheduled_departure_utc),
      estimated: realign(d.estimated_departure_utc),
      platform:
        d.platform_number != null && String(d.platform_number).trim() !== ""
          ? String(d.platform_number).trim()
          : null,
    };
  });

  return {
    runRef,
    destination: pattern.runs?.[runRef]?.destination_name?.trim() || headsign,
    stops,
  };
}
