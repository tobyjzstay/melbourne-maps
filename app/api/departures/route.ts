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

// Merge the TramTracker board with the PTV/GTFS tram departures into one list, so both
// sources show — TramTracker taking priority per trip:
//   • a TramTracker prediction matched to a PTV departure (paired ordinally within the
//     SAME route number, by time) renders the TramTracker estimate but takes the PTV
//     row's real scheduled time, trip_id (for click-through) and PTV estimate;
//   • a PTV departure with no TramTracker prediction stays as a PTV-only row;
//   • a TramTracker prediction with no PTV departure (e.g. a short-working "3a" that
//     terminates here) stays as a TramTracker-only row.
function mergeTramBoard(ttRows: StopDeparture[], ptvTram: StopDeparture[]): StopDeparture[] {
  const byRoute = new Map<string, StopDeparture[]>();
  for (const d of ptvTram) (byRoute.get(d.routeNumber) ?? byRoute.set(d.routeNumber, []).get(d.routeNumber)!).push(d);
  for (const list of byRoute.values()) list.sort((a, b) => a.scheduled.localeCompare(b.scheduled));
  const cursor = new Map<string, number>();
  const usedPtv = new Set<StopDeparture>();
  const merged: StopDeparture[] = [];
  for (const tt of ttRows) {
    const list = byRoute.get(tt.routeNumber);
    const i = list ? (cursor.get(tt.routeNumber) ?? 0) : 0;
    if (list && i < list.length) {
      const p = list[i];
      cursor.set(tt.routeNumber, i + 1);
      usedPtv.add(p);
      // Render TramTracker's prediction, but carry PTV's real schedule + trip context.
      merged.push({ ...tt, scheduled: p.scheduled, tripId: p.tripId, directionId: p.directionId, shapeId: p.shapeId, estimatedPtv: p.estimated ?? null });
    } else {
      merged.push(tt); // TramTracker-only
    }
  }
  for (const p of ptvTram) if (!usedPtv.has(p)) merged.push(p); // PTV-only departures
  return merged;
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
    // TramTracker is preferred for trams. Merge it with the PTV tram departures so both
    // show (TramTracker wins per matched trip); other modes stay PTV. Sort by time.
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
