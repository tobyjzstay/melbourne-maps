import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";
import { LocationType } from "@/types/gtfs";
import type { Fleet } from "../fleet";
import { stationCode } from "../rail-stations";
import { getRouteCode } from "../routes";
import { busStopNumber, formatStopName, TT_STOP_PREFIX } from "../stop-name";
import { TRAM_STOP_MAP } from "../tram-stops";

/**
 * The searchable vocabulary, shared by the client index (app/filters/search.ts) and the server's
 * (/api/search) so the two build identical terms and can be diffed over a query corpus.
 *
 * Terms are tagged by field so each gets its own minimum length and match mode: a code or id only hits
 * when typed (near) in full, while names match on any fragment.
 */
export type TermKind =
  | "name"
  | "routeCode"
  | "stationCode"
  | "stopId"
  | "vehicleId"
  | "vehicleIdNum"
  | "vehicleClass"
  | "stopDesignation"; // the tram stop number ("#45"/"D2") — matched only as "#45" / "Stop 45"
export type MatchMode = "substring" | "prefix" | "exact";
export type Term = { k: TermKind; t: string };

export const TERM_RULES: Record<
  Exclude<TermKind, "stopDesignation">,
  { minLen: number; mode: MatchMode }
> = {
  // Substring at two characters is very broad ("rd" is inside 15,679 stop names, "st" 15,434), but
  // results are paged (LIMITS in app/api/search/route.ts), so a broad query costs one page and ranking
  // keeps the close matches on it.
  name: { minLen: 2, mode: "substring" },
  routeCode: { minLen: 1, mode: "exact" }, // "19" is route 19, not 190/191/G19
  stationCode: { minLen: 2, mode: "exact" }, // rail station code, exact: "MCE" → Melbourne Central
  stopId: { minLen: 1, mode: "exact" }, // stop_code / TramTracker StopNo — the whole number
  vehicleId: { minLen: 3, mode: "exact" }, // full fleet/car id ("213", "V2227", "9027M")
  vehicleIdNum: { minLen: 3, mode: "exact" }, // its digits-only core — matches a notch below a full id
  vehicleClass: { minLen: 1, mode: "prefix" }, // class prefix to an alpha→digit boundary: "C"→C1/C2 not CE
};

export const lower = (s: string) => s.toLowerCase();
export const makeTerm = (t: string, k: TermKind): Term => ({ t, k });

// Inverted from the StopNo→stop_id bridge. Trams carry no GTFS stop_code, so this is the only way to
// search a tram stop by its flag number. An "A & B" stop can have more than one StopNo.
const STOP_NOS_BY_STOP_ID: Map<string, number[]> = (() => {
  const m = new Map<string, number[]>();
  for (const [no, stopId] of Object.entries(TRAM_STOP_MAP)) {
    if (!stopId) continue;
    const list = m.get(stopId);
    if (list) list.push(Number(no));
    else m.set(stopId, [Number(no)]);
  }
  return m;
})();

/** A TramTracker-only stop (`tt:1297`) has no bridge entry, so its StopNo is read from its id. */
export function tramStopNos(stopId: string): number[] | undefined {
  return stopId.startsWith(TT_STOP_PREFIX)
    ? [Number(stopId.slice(TT_STOP_PREFIX.length))]
    : STOP_NOS_BY_STOP_ID.get(stopId);
}

/**
 * Skips unmappable stops and non-boardable nodes (a parent Station/Entrance/Node often shares the
 * station's name, so it would show as a duplicate row). Station platforms are excluded by the caller,
 * which knows the stations.
 */
export function isSearchableStop(stop: Stop): boolean {
  if (stop.locationType != null && stop.locationType !== LocationType.Stop)
    return false;
  return stop.lat != null && stop.lon != null;
}

export function stopTerms(stop: Stop): Term[] {
  const clean = formatStopName(stop.name ?? "");
  const terms: Term[] = [makeTerm(lower(clean), "name")];
  const raw = lower(stop.name ?? "");
  if (raw && raw !== lower(clean)) terms.push(makeTerm(raw, "name")); // raw keeps the "#45"/"n-" stop numbers
  // stop_code is a copy of stop_id in this feed (never a real passenger number), but indexing it keeps a
  // stop findable by typing its internal id.
  if (stop.stopCode)
    terms.push(makeTerm(lower(String(stop.stopCode)), "stopId"));
  const ttNos = tramStopNos(stop.id);
  if (ttNos) for (const n of ttNos) terms.push(makeTerm(String(n), "stopId"));
  if (stop.stopNumber)
    terms.push(makeTerm(lower(stop.stopNumber), "stopDesignation"));
  // Bus/coach PTV flag "Stop ID".
  const busNo = busStopNumber(stop);
  if (busNo) terms.push(makeTerm(busNo, "stopId"));
  return terms;
}

/**
 * A stop row's muted second line: "Stop 45 · 4145", "Stop 45", or "4145". "Stop N" is the tram stop
 * number or a bus/coach PTV flag "Stop ID" (not stop_code, which is just the stop_id here); a bare
 * number is a TramTracker StopNo.
 */
export function stopSubLabel(stop: Stop): string | null {
  const ttNos = tramStopNos(stop.id);
  const stopNo = stop.stopNumber ?? busStopNumber(stop);
  const tt = ttNos?.length ? ttNos.join(", ") : null;
  return stopNo ? `Stop ${stopNo}${tt ? ` · ${tt}` : ""}` : tt;
}

export function stationTerms(stationId: string, name: string): Term[] {
  const terms: Term[] = [makeTerm(lower(name), "name")];
  const code = stationCode(stationId);
  if (code) terms.push(makeTerm(lower(code), "stationCode"));
  return terms;
}

/**
 * `headsigns` are the displayed (getName-stripped) destinations of variants whose trip carries one; the
 * caller resolves them because what counts as a variant differs between the two indexes. Order matters:
 * an exact tie on score and length keeps the first term, so the route's identity precedes destinations.
 */
export function routeTerms(route: Route, headsigns: Iterable<string>): Term[] {
  const code = getRouteCode(route) ?? "";
  const long = route.longName ?? "";
  const short = route.shortName ?? "";
  const terms: Term[] = [makeTerm(lower(code), "routeCode")];
  if (long) terms.push(makeTerm(lower(long), "name"));
  if (short && lower(short) !== lower(code))
    terms.push(makeTerm(lower(short), "name"));
  for (const headsign of headsigns)
    terms.push(makeTerm(lower(headsign), "name"));
  return terms;
}

/**
 * Searched as vehicleClass (alpha-boundary prefix rule): label, name, each unit's letter prefix ("HILL"
 * from "HILL-02"), and the designator letter of its id ("V1201" → "V" VLocity; metro/tram ids start
 * with a digit).
 */
export function fleetClassTokens(fleet: Fleet): string[] {
  const out = new Set<string>();
  if (fleet.label) out.add(lower(fleet.label));
  if (fleet.name) out.add(lower(fleet.name));
  for (const f of fleet.ids ?? []) {
    const unitPrefix = f.unit.match(/^[a-z]{2,}/i)?.[0];
    if (unitPrefix) out.add(lower(unitPrefix));
    // Also the whole segment before "-", so a prefix with digits is searchable: "XT2017" from "XT2017-01".
    const segPrefix = f.unit.split("-")[0];
    if (segPrefix) out.add(lower(segPrefix));
    const idPrefix = f.id.match(/^[a-z]+/i)?.[0];
    if (idPrefix) out.add(lower(idPrefix));
  }
  return [...out];
}
