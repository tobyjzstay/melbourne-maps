export const dynamic = "force-dynamic";

import { getStopDepartures, getStopPtvId, getTramRouteIdByNumber } from "@/app/api/util";
import { getTramTrackerStopBoard } from "@/app/api/tramtracker";
import { getTimestamp } from "@/app/util";
import { StopDeparture, StopDeparturesResponse } from "@/types/departures";
import { RouteType } from "@/types/gtfs";
import cache from "memory-cache";
import { gtfsToPtvRouteType, ptvConfigured, ptvGet } from "../ptv";

// Next arriving services at a stop: the GTFS static schedule, overlaid with PTV
// Timetable real-time estimates when the stop carries a PTV id (stop_url) and the
// API is configured. Estimates refresh often, so cache each stop for 20s.
const CACHE_MS = 20_000;

const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { "Content-Type": "application/json" } });

// Subset of the PTV /v3/departures response we consume.
type PtvDeparture = {
  route_id: number;
  scheduled_departure_utc: string | null;
  estimated_departure_utc: string | null;
};
type PtvDeparturesResponse = {
  departures?: PtvDeparture[];
  routes?: Record<string, { route_number?: string; route_name?: string }>;
};

const minute = (iso: string | null | undefined) => (iso ? iso.slice(0, 16) : ""); // YYYY-MM-DDTHH:MM
const normNum = (s: string | null | undefined) => String(s ?? "").trim().toLowerCase();

// Overlay PTV estimates onto the scheduled rows, matching on departure minute
// (a stop rarely has two same-minute departures) with a route-number tiebreak.
async function withEstimates(stopId: string, scheduled: StopDeparture[]): Promise<{ live: boolean; rows: StopDeparture[] }> {
  const ptvId = getStopPtvId(stopId);
  if (!ptvConfigured() || ptvId == null || scheduled.length === 0) {
    return { live: false, rows: scheduled };
  }

  // One PTV call per distinct mode present in the schedule (usually one).
  const ptvTypes = [...new Set(scheduled.map((d) => gtfsToPtvRouteType(d.routeType)))];
  // minute → list of { estimated, routeNumber } from PTV.
  const byMinute = new Map<string, { estimated: string | null; routeNumber: string }[]>();
  let any = false;
  for (const t of ptvTypes) {
    try {
      const res = await ptvGet<PtvDeparturesResponse>(
        `/v3/departures/route_type/${t}/stop/${ptvId}?max_results=60&include_cancelled=false&expand=Route`,
      );
      any = true;
      for (const d of res.departures ?? []) {
        const key = minute(d.scheduled_departure_utc);
        if (!key) continue;
        const routeNumber = normNum(res.routes?.[String(d.route_id)]?.route_number);
        const list = byMinute.get(key) ?? [];
        list.push({ estimated: d.estimated_departure_utc ?? null, routeNumber });
        byMinute.set(key, list);
      }
    } catch (error) {
      console.error(getTimestamp(), "PTV departures failed for stop", stopId, "route_type", t, error);
    }
  }
  if (!any) return { live: false, rows: scheduled };

  const rows = scheduled.map((d) => {
    const candidates = byMinute.get(minute(d.scheduled));
    if (!candidates || candidates.length === 0) return d;
    const want = normNum(d.routeNumber);
    // Prefer the candidate whose route number matches; else the first with an estimate.
    const match =
      candidates.find((c) => c.routeNumber && want && c.routeNumber === want) ??
      candidates.find((c) => c.estimated) ??
      candidates[0];
    return { ...d, estimated: match.estimated };
  });
  return { live: true, rows };
}

// TramTracker is the authoritative real-time board for a tram stop: it lists every
// upcoming tram physically arriving (including services that TERMINATE here, which
// the GTFS departure schedule omits — that's why our old board only showed one
// route). Build tram rows straight from those predictions. Returns null when the
// stop has no TramTracker mapping or the service is unavailable → PTV fallback.
async function tramTrackerBoard(stopId: string): Promise<StopDeparture[] | null> {
  const preds = await getTramTrackerStopBoard(stopId);
  if (!preds || preds.length === 0) return null;
  const routeIdByNumber = getTramRouteIdByNumber();
  const rows: StopDeparture[] = [];
  for (const p of preds) {
    if (!p.predicted) continue;
    // TramTracker RouteNo carries a variant suffix ("3a"); GTFS short_names are bare.
    const base = p.routeNo.replace(/[^0-9].*$/, "");
    const suffix = p.routeNo.slice(base.length);
    rows.push({
      tripId: "", // TramTracker predictions have no GTFS trip; located via vehicleNo
      routeId: routeIdByNumber.get(base) ?? "",
      routeType: RouteType.Tram,
      routeNumber: p.routeNo,
      suffix,
      destination: p.destination,
      directionId: null,
      shapeId: null,
      scheduled: p.predicted, // no schedule from TramTracker; use the prediction
      estimated: p.predicted,
      estimatedTt: p.predicted, // PTV estimate attached later (ordinal match)
      estimatedPtv: null,
      vehicleNo: p.vehicleNo || null,
    });
  }
  rows.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  return rows;
}

// PTV's tram real-time estimates come from TramTracker (Yarra Trams) — verified: a PTV
// departure's estimated time equals TramTracker's prediction for the same tram to the
// minute. So a PTV departure and a TramTracker prediction on the same route at the same
// estimated time are the SAME tram; listing both duplicates it. PTV already carries every
// scheduled departure (with its real scheduled time + that estimate), so the board is:
//   • every PTV tram departure — its estimate is TramTracker's, so surfaced as estimatedTt;
//   • plus any TramTracker prediction PTV doesn't already show (chiefly services that
//     TERMINATE here, which PTV omits from departures).
// Deduped by route + estimated time rather than merged, so a tram appears exactly once.
function mergeTramBoard(ttRows: StopDeparture[], ptvTram: StopDeparture[]): StopDeparture[] {
  const base = (r: string) => r.replace(/[^0-9].*$/, ""); // "3a" → "3" (PTV uses the base number)
  const rows: StopDeparture[] = ptvTram.map((p) => ({ ...p, estimatedTt: p.estimated ?? null, estimatedPtv: null }));
  // (base route, estimate epoch) that PTV already shows — a TramTracker prediction close
  // to one of these is the same physical tram.
  const shown = rows
    .filter((p) => p.estimated)
    .map((p) => ({ route: base(p.routeNumber), t: Date.parse(p.estimated!) }));
  const DUP_MS = 90_000; // same base route within 1.5 min of a PTV estimate ⇒ same tram
  for (const tt of ttRows) {
    const t = tt.estimatedTt ? Date.parse(tt.estimatedTt) : NaN;
    const dup = !Number.isNaN(t) && shown.some((s) => s.route === base(tt.routeNumber) && Math.abs(s.t - t) <= DUP_MS);
    if (!dup) rows.push(tt); // TramTracker-only (e.g. a service terminating here)
  }
  return rows;
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const stopId = url.searchParams.get("stop_id");
  if (!stopId) return json(JSON.stringify({ error: "stop_id is required" }), 400);

  const windowMin = Number(url.searchParams.get("window") ?? 120) || 120;
  const limit = Number(url.searchParams.get("limit") ?? 100) || 100;

  const cacheKey = `departures:${stopId}:${windowMin}:${limit}`;
  const cached = cache.get(cacheKey) as string | null;
  if (cached) return json(cached);

  try {
    const scheduled = getStopDepartures(stopId, { windowMin, limit });
    // PTV covers every mode from the GTFS schedule. Tag each row's estimate as PTV.
    const ptv = await withEstimates(stopId, scheduled);
    const ptvRows = ptv.rows.map((d) => ({ ...d, estimatedPtv: d.estimated ?? null, estimatedTt: null }));
    // For trams, PTV's estimates already come from TramTracker — dedupe the two (by route
    // + estimate time) so a tram isn't listed twice, adding only TramTracker's rows PTV
    // lacks (terminating services). Other modes stay PTV. Sort by time.
    const ttTram = await tramTrackerBoard(stopId);
    let rows: StopDeparture[] = ptvRows;
    let source: StopDeparturesResponse["source"] = ptv.live ? "ptv" : "schedule";
    if (ttTram) {
      const ptvTram = ptvRows.filter((d) => d.routeType === RouteType.Tram);
      const nonTram = ptvRows.filter((d) => d.routeType !== RouteType.Tram);
      rows = [...mergeTramBoard(ttTram, ptvTram), ...nonTram]
        .sort((a, b) => (a.estimated ?? a.scheduled).localeCompare(b.estimated ?? b.scheduled))
        .slice(0, limit);
      source = "tramtracker";
    }
    const live = source !== "schedule";
    const body = JSON.stringify({ stopId, live, source, departures: rows } satisfies StopDeparturesResponse);
    cache.put(cacheKey, body, CACHE_MS);
    return json(body);
  } catch (error) {
    console.error(getTimestamp(), "Failed to build departures for stop", stopId, error);
    return json(
      JSON.stringify({ stopId, live: false, source: "schedule", departures: [] } satisfies StopDeparturesResponse),
      500,
    );
  }
}
