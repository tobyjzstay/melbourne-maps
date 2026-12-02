import { getFleetRoster } from "../fleet";
import { once } from "../once";
import { fleetClassTokens, lower, Term, TermKind, TERM_RULES } from "./terms";

/**
 * Query analysis and per-entry scoring, shared by the client's in-memory index and the server's so they
 * can't rank differently. Result ordering, shaped by what a result is (icon order, unit id, name), stays
 * with each index.
 */

// Does query `q` prefix-match token `t` on a valid boundary? It must land on an alpha→digit (or end)
// boundary ("c" → "c1", not "ce" (Comeng)) and never stop mid-number: "xt2" must not match "xt2016", nor
// "e1" match "e1.5". A query that splits a digit run or decimal must be typed in full.
export const classBoundary = (t: string, q: string): boolean => {
  if (!t.startsWith(q)) return false;
  const next = t.charAt(q.length);
  if (next === "") return true; // exact / full prefix
  if (/[a-z]/i.test(next)) return false; // stopped mid-word (a letter follows)
  const endsInDigit = /\d/.test(q.charAt(q.length - 1));
  const continuesNumber =
    /\d/.test(next) || (next === "." && /\d/.test(t.charAt(q.length + 1)));
  if (endsInDigit && continuesNumber) return false;
  return true;
};

// A prefix of a class label/name on a valid boundary; a named class is reached by its full label ("ce",
// "xt1") or name ("comeng"). Mirrors vehicleClass matching in scoreTerms.
export const classMatches = (c: string, q: string) => classBoundary(c, q);

// Every distinct lower-cased class token from the roster: labels/names (Z3, B2, Comeng, HCMT, …) and
// unit-type prefixes (HILL, IRS, NIRS, …).
const FLEET_CLASSES = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const c of fleetClassTokens(fleet)) s.add(c);
  return [...s];
});

// Every distinct lower-cased unit id: "xt2017-11", "hill-28", "irs-05", …
const FLEET_UNITS = once((): string[] => {
  const s = new Set<string>();
  for (const { fleet } of getFleetRoster())
    for (const f of fleet.ids ?? []) if (f.unit) s.add(lower(f.unit));
  return [...s];
});

// The text names a fleet class, so vehicles match by their vehicleClass term and live + roster vehicles
// merge into one id-sorted list.
export const isClassQuery = (q: string) =>
  FLEET_CLASSES().some((c) => classMatches(c, q));

// A prefix of a real unit id on an alpha→digit (or end) boundary ("xt2017" → "xt2017-11", "hill" →
// "hill-28"): typed past the class token, which isClassQuery misses. Mirrors unitOf's per-result filter.
export const isUnitQuery = (q: string) =>
  FLEET_UNITS().some((u) => classMatches(u, q));

/** Resolved once per search rather than once per entry. */
export type ParsedQuery = {
  // Vehicles/fleet then match by vehicleClass and sort by id.
  classQuery: boolean;
  /** "#45", "#d2", "stop 45", "stop d2". When set, only tram stop-number terms match (exact), so a bare
   *  "45" never triggers it. */
  desig: string | null;
  numeric: boolean;
  /** Trimmed and lower-cased. Empty means no query: callers return nothing rather than everything. */
  q: string;
  // Sort the vehicle/fleet group by unit (then id): a class or unit query.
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

/** Coarse band (strong → weak), fine score, and which field won. */
export type Score = {
  /**
   * Coarse band, the first sort key. Two bands: a match at the start of the term and at a word start are
   * both what the user typed (with three, mode as the second key walked the mode order three times over).
   * `score` separates them within the band. Band 1 is a mid-word match ("Ea(st) Coburg" for "st").
   */
  band: number;
  /** A class query uses this to drop incidental matches. */
  matchKind: TermKind | null;
  score: number;
};

/**
 * Score one entry's terms against a parsed query, or null when nothing matched. The best term wins; ties
 * go to the shorter term (more specific), then the first, so term order is part of each builder's contract
 * in terms.ts.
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
        // Station codes prefix freely; class terms need a valid boundary (see classBoundary).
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
    // See Score.band.
    band: best <= 2 ? 0 : 1,
    score: best,
    matchKind: bestKind,
  };
}
