import { getFleetRoster } from "../fleet";
import { once } from "../once";
import { fleetClassTokens, lower, Term, TermKind, TERM_RULES } from "./terms";

/**
 * Query analysis and per-entry scoring — the half of search that is pure text, shared by the client's
 * in-memory index and the server's so the two cannot rank differently.
 *
 * What is NOT here is the ordering of the RESULTS, which is shaped by what a result IS (a route's icon
 * order, a vehicle's unit id, a station's name) rather than by the query. That stays with each index.
 */

// Does query `q` prefix-match token `t` on a valid boundary? The prefix must land on an alpha→digit (or
// end) boundary — so "c" → "c1"/"c2", "e" → "e1"/"e2", but NOT "ce" (Comeng) — AND it must never stop in
// the middle of a number: "xt2" must not match "xt2016" (its number is 2016, not 2), and "e1" must not
// match "e1.5" (its number is 1.5, not 1). A class label ends its own number ("xt2", "c1", "e1") and a
// unit prefix carries the whole batch number ("xt2016"), so reaching either is fine; a query that splits
// a number — a bare digit run OR a decimal — is neither, and must be typed out in full.
export const classBoundary = (t: string, q: string): boolean => {
  if (!t.startsWith(q)) return false;
  const next = t.charAt(q.length);
  if (next === "") return true; // exact / full prefix
  if (/[a-z]/i.test(next)) return false; // stopped mid-word (a letter follows)
  // A query ending in a digit must not be followed by more of the same number — another digit
  // ("xt2"→"xt2016") or a decimal point that extends it ("e1"→"e1.5").
  const endsInDigit = /\d/.test(q.charAt(q.length - 1));
  const continuesNumber =
    /\d/.test(next) || (next === "." && /\d/.test(t.charAt(q.length + 1)));
  if (endsInDigit && continuesNumber) return false;
  return true;
};

// Whether a query names a fleet class: a prefix of a class label/name on a valid boundary — so "c" →
// "c1"/"c2" and "e" → "e1"/"e2", but NOT "ce" (Comeng) or "comeng". A named class is reached by its full
// label ("ce", "sm", "xt1", "xt2") or full name ("comeng"). Mirrors vehicleClass matching in scoreTerms.
export const classMatches = (c: string, q: string) => classBoundary(c, q);

// Every distinct fleet class token — label/name (Z3, B2, Comeng, HCMT, …) and unit-type prefix (HILL,
// IRS, NIRS, …) — lower-cased, from the roster. Built once. Drives the class-query detection below.
const FLEET_CLASSES = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const c of fleetClassTokens(fleet)) s.add(c);
  return [...s];
});

// Every distinct fleet unit id (lower-cased) — "xt2017-11", "hill-28", "irs-05", … Built once. Drives the
// unit-query detection below.
const FLEET_UNITS = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const f of fleet.ids ?? []) if (f.unit) s.add(lower(f.unit));
  return [...s];
});

// A class query — the text names a fleet class, so vehicles/dummies match by their vehicleClass term and
// live + dummy vehicles merge into one id-sorted list.
export const isClassQuery = (q: string) =>
  FLEET_CLASSES().some((c) => classMatches(c, q));

// A unit query — the text is a prefix of a real unit id landing on an alpha→digit (or end) boundary, so
// "xt2017" → "xt2017-11" and "hill" → "hill-28". Unlike a class query this catches a partial/full unit id
// typed past the class prefix (which isClassQuery misses, since "xt2017" isn't the class token "xt").
// Both class and unit queries drive the by-unit sort. Mirrors unitOf's per-result filter.
export const isUnitQuery = (q: string) =>
  FLEET_UNITS().some((u) => classMatches(u, q));

/** What a raw query means, resolved once per search rather than once per entry. */
export type ParsedQuery = {
  // Naming a fleet class — vehicles/fleet then match by vehicleClass and sort by id.
  classQuery: boolean;
  /** A "stop designation" query — "#45", "#d2", "stop 45", "stop d2". When set, ONLY tram stop-number
   *  terms match (exact), so the designation is reachable but a bare "45" never triggers it. */
  desig: string | null;
  numeric: boolean;
  /** The trimmed, lower-cased text everything matches against. Empty means "no query" — callers return
   *  nothing rather than matching everything. */
  q: string;
  // A class OR unit query sorts the vehicle/fleet group by unit (then id). A unit query — e.g. "xt2017"
  // or "hill-03" — isn't a class token, so it needs its own detection or it falls back to relevance order.
  unitSort: boolean;
};

export function parseQuery(query: string): ParsedQuery {
  const q = query.trim().toLowerCase();
  const classQuery = isClassQuery(q);
  return {
    q,
    numeric: /\d/.test(q),
    classQuery,
    unitSort: classQuery || isUnitQuery(q),
    desig:
      q.match(/^#\s*([a-z]?\d+[a-z]?)$/)?.[1] ??
      q.match(/^stop\s+([a-z]?\d+[a-z]?)$/)?.[1] ??
      null,
  };
}

/** How well one entry matched: its coarse band (strong → weak), its fine score, and which field won. */
export type Score = {
  /**
   * Coarse band, and the FIRST sort key — so it decides what the list is grouped into before
   * anything else does.
   *
   * Two bands, not three. A match at the start of the term and one at the start of a word inside it
   * are both the thing the user typed, so they belong in one group: it was three bands, and with
   * mode as the second key that walked the whole mode order three times over — trams, trains, buses;
   * reset; trams, trains, buses. `score` below still separates them WITHIN the band, so "Sth Melb
   * Beach" still precedes "Kew via St Kilda".
   *
   * Band 1 is the remainder: a match in the middle of a word, which is a different kind of answer
   * ("Ea(st) Coburg" for "st") and earns its own group at the end.
   */
  band: number;
  /** The field the best term belonged to — a class query uses this to drop incidental matches. */
  matchKind: TermKind | null;
  score: number;
};

/**
 * Score one entry's terms against a parsed query, or null when nothing matched.
 *
 * The best term wins; ties go to the SHORTER term (a query is a bigger share of it, so it is the more
 * specific match), and an exact tie on both keeps the first — which is why term order is part of each
 * builder's contract in terms.ts.
 */
export function scoreTerms(terms: Term[], parsed: ParsedQuery): Score | null {
  const { q, desig } = parsed;
  if (!q) return null;
  let best = Infinity;
  let bestLen = Infinity;
  let bestKind: TermKind | null = null;
  for (const { t, k } of terms) {
    if (k === "stopDesignation") {
      if (desig !== null && t === desig && best > 0) {
        best = 0;
        bestLen = t.length;
        bestKind = k;
      }
      continue;
    }
    if (desig !== null) continue; // a designation query matches nothing but designations
    const rule = TERM_RULES[k];
    if (q.length < rule.minLen) continue; // too short to match this field
    let s: number;
    if (rule.mode === "exact") {
      if (t !== q) continue;
      s = k === "vehicleIdNum" ? 1 : 0; // a digits-only id match ranks below a full-id match
    } else {
      const i = t.indexOf(q);
      if (i === -1) continue;
      if (rule.mode === "prefix") {
        if (i !== 0) continue; // must match from the start
        // A class prefix must land on a valid boundary: "c" matches "c1"/"c2" but not "ce"/"comeng", and
        // "xt2" (the class) must not bleed into "xt2016" (a unit prefix — its number is 2016, not 2). A
        // named class/unit is reached by its full label/prefix. (Station codes prefix freely.)
        if (k === "vehicleClass" && !classBoundary(t, q)) continue;
      }
      s = t === q ? 0 : i === 0 ? 1 : t[i - 1] === " " ? 2 : 3;
    }
    if (s < best || (s === best && t.length < bestLen)) {
      best = s;
      bestLen = t.length;
      bestKind = k;
    }
  }
  if (best === Infinity) return null;
  return {
    // Band 0 is everything that matched at the start of the term or of a word in it; band 1 is a
    // mid-word match. See Score.band.
    band: best <= 2 ? 0 : 1,
    score: best,
    matchKind: bestKind,
  };
}
