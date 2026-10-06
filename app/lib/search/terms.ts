import type { Route } from "@/types/route";
import type { Stop } from "@/types/stop";
import { LocationType } from "@/types/gtfs";
import type { Fleet } from "../fleet";
import { stationCode } from "../rail-stations";
import { getRouteCode } from "../routes";
import { busStopNumber, formatStopName, TT_STOP_PREFIX } from "../stop-name";
import { TRAM_STOP_MAP } from "../tram-stops";

/**
 * The searchable vocabulary — what a query can match, and how.
 *
 * Shared by BOTH search implementations: the client's in-memory index (app/filters/search.ts) and the
 * server's (/api/search). The point of the split is that they cannot drift: a stop is indexed by the
 * same terms, under the same rules, wherever the index is built — so the two can be diffed against each
 * other over a query corpus and expected to agree exactly.
 *
 * A term is tagged by FIELD so matching can apply per-field rules — a minimum query length and a match
 * mode (substring / prefix / exact). That reduces noise: a code or id is only a hit when you type it
 * (near) in full, while names still match on any fragment.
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
  // Stop/route names + (literal) headsigns. Two, which a name being matched ANYWHERE inside it makes
  // very broad: Melbourne names the overwhelming majority of its stops "<something> St" or
  // "<something> Rd", so "rd" is inside 15,679 of them and "st" 15,434. That was briefly raised to
  // three to bound the response, and it is two again because bounding the response is no longer this
  // rule's job — the results are paged (see LIMITS in app/api/search/route.ts), so a broad query
  // costs one page however many it matches, and the ranking puts the close matches on that page.
  name: { minLen: 2, mode: "substring" },
  routeCode: { minLen: 1, mode: "exact" }, // "19" is route 19, not 190/191/G19
  stationCode: { minLen: 2, mode: "exact" }, // rail station code, exact: "MCE" → Melbourne Central
  stopId: { minLen: 1, mode: "exact" }, // stop_code / TramTracker StopNo — the whole number
  vehicleId: { minLen: 3, mode: "exact" }, // full fleet/car id ("213", "V2227", "9027M")
  vehicleIdNum: { minLen: 3, mode: "exact" }, // its digits-only core — matches a notch below a full id
  vehicleClass: { minLen: 1, mode: "prefix" }, // class prefix to an alpha→digit boundary: "C"→C1/C2 not CE
};

export const lower = (s: string) => s.toLowerCase();
export const T = (t: string, k: TermKind): Term => ({ t, k });

// stop_id → TramTracker StopNo(s), inverted once from the StopNo→stop_id bridge. Trams carry no GTFS
// stop_code, so this is the only way to search a tram stop by the number on its physical flag. An "A & B"
// stop can be reached by more than one StopNo, so the values are arrays.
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

/**
 * The TramTracker StopNo(s) reachable at a stop, or undefined for a stop with none.
 *
 * A TramTracker-ONLY stop carries its StopNo in its id — the bridge has no entry to find it by, which is
 * why the ingest minted `tt:1297` in the first place.
 */
export function tramStopNos(stopId: string): number[] | undefined {
  return stopId.startsWith(TT_STOP_PREFIX)
    ? [Number(stopId.slice(TT_STOP_PREFIX.length))]
    : STOP_NOS_BY_STOP_ID.get(stopId);
}

/**
 * Whether a stop belongs in the index at all — skip unmappable ones and non-boardable nodes (a parent
 * Station/Entrance/Node often shares the station's name, so it would show as a bare duplicate row).
 * Station platforms are excluded separately, by the caller, because only it knows the stations.
 */
export function isSearchableStop(stop: Stop): boolean {
  if (stop.locationType != null && stop.locationType !== LocationType.Stop)
    return false;
  return stop.lat != null && stop.lon != null;
}

/** The terms one stop is findable by: its name (both forms), and every number printed on or about it. */
export function stopTerms(stop: Stop): Term[] {
  const clean = formatStopName(stop.name ?? "");
  const terms: Term[] = [T(lower(clean), "name")];
  const raw = lower(stop.name ?? "");
  if (raw && raw !== lower(clean)) terms.push(T(raw, "name")); // raw keeps the "#45"/"n-" stop numbers
  // stop_code is a copy of stop_id in this feed (never a real passenger number), but indexing it keeps a
  // stop findable by typing its internal id.
  if (stop.stopCode) terms.push(T(lower(String(stop.stopCode)), "stopId"));
  const ttNos = tramStopNos(stop.id);
  if (ttNos) for (const n of ttNos) terms.push(T(String(n), "stopId"));
  // Tram stop number (from the "#45"/"#D2" name suffix) — searched only as "#45"/"Stop 45".
  if (stop.stopNumber) terms.push(T(lower(stop.stopNumber), "stopDesignation"));
  // Bus/coach PTV flag "Stop ID" — searchable by that number, like a tram's.
  const busNo = busStopNumber(stop);
  if (busNo) terms.push(T(busNo, "stopId"));
  return terms;
}

/**
 * A stop row's muted second line: the tram's "#45" route number (stop.stopNumber), else a bus/coach
 * stop's PTV flag "Stop ID" — NOT stop_code, which is just the stop_id here. It takes the "Stop N" label;
 * the TramTracker StopNo follows after " · ". A stop with only a TramTracker StopNo shows it bare (it
 * isn't a "Stop N"): "Stop 45 · 4145", "Stop 45", or "4145".
 */
export function stopSubLabel(stop: Stop): string | null {
  const ttNos = tramStopNos(stop.id);
  const stopNo = stop.stopNumber ?? busStopNumber(stop);
  const tt = ttNos?.length ? ttNos.join(", ") : null;
  return stopNo ? `Stop ${stopNo}${tt ? ` · ${tt}` : ""}` : tt;
}

/** A rail station is findable by its name and by the badge code its parent-station id carries ("MCE"). */
export function stationTerms(stationId: string, name: string): Term[] {
  const terms: Term[] = [T(lower(name), "name")];
  const code = stationCode(stationId);
  if (code) terms.push(T(lower(code), "stationCode"));
  return terms;
}

/**
 * A route's own terms (code + names) followed by one per variant destination, so a headsign search still
 * surfaces the route.
 *
 * `headsigns` are the DISPLAYED (getName-stripped) destinations, and only for variants whose trip
 * actually carries one — the caller resolves both, because what counts as a variant differs between the
 * two indexes. Order matters: terms are scanned in order and an exact tie on score AND length keeps the
 * first, so the route's own identity is offered before its destinations.
 */
export function routeTerms(route: Route, headsigns: Iterable<string>): Term[] {
  const code = getRouteCode(route) ?? "";
  const long = route.longName ?? "";
  const short = route.shortName ?? "";
  const terms: Term[] = [T(lower(code), "routeCode")];
  if (long) terms.push(T(lower(long), "name"));
  if (short && lower(short) !== lower(code))
    terms.push(T(lower(short), "name"));
  for (const headsign of headsigns) terms.push(T(lower(headsign), "name"));
  return terms;
}

/**
 * The class-like tokens a fleet is searchable by (as vehicleClass, so the alpha-boundary prefix rule
 * applies): its label, its name, each unit's type prefix (leading letters of a unit id, 2+ chars — so
 * "HILL"/"IRS"/"NIRS" from "HILL-02"), and the fleet designator letter of its id ("V1201" → "V" VLocity,
 * "S7001" → "S" Sprinter; metro/tram ids start with a digit, so none). Deduped.
 */
export function fleetClassTokens(fleet: Fleet): string[] {
  const out = new Set<string>();
  if (fleet.label) out.add(lower(fleet.label));
  if (fleet.name) out.add(lower(fleet.name));
  for (const f of fleet.ids ?? []) {
    const unitPrefix = f.unit.match(/^[a-z]{2,}/i)?.[0];
    if (unitPrefix) out.add(lower(unitPrefix));
    // The whole unit-id prefix (segment before the first "-"), generically — so a batch prefix that
    // carries digits is searchable too: "XT2017" from "XT2017-01" (the letter-only match above yields
    // just "XT"), alongside "HILL"/"FIRS"/"IRS" from their units.
    const segPrefix = f.unit.split("-")[0];
    if (segPrefix) out.add(lower(segPrefix));
    const idPrefix = f.id.match(/^[a-z]+/i)?.[0];
    if (idPrefix) out.add(lower(idPrefix));
  }
  return [...out];
}
