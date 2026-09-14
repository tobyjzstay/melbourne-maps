// Shared-arc storage for route geometry.
//
// A polyline is stored as an ordered list of references to ARCS — runs of coordinates held once and
// shared by everything that drives over them. Two things share, and both matter:
//
//  · WITHIN one feed, routes 1, 3, 5, 6, 16, 64, 67 and 72 all run down Swanston Street. That run is
//    stored once and referenced eight times, instead of eight copies of the same coordinates.
//  · ACROSS feeds, next week's zip re-cuts the same corridor under a new shape_id — PTV renames every
//    shape_id each publication, and a truncation or extension makes a whole new polyline out of track
//    that has not moved. Measured over three consecutive weeks of the real feed: 94.6–99.1% of the
//    segments in each week's "new" geometries already existed, which takes the cost of keeping a week
//    of history from 52.8% of a snapshot down to 0.5%.
//
// The second is why matching is by CONTENT and never by shape_id: between 27 Aug and 8 Sep 2026 all
// 1,697 tram shape_ids disappeared and were replaced, while the track underneath was the same.
//
// ─── How a polyline is matched ─────────────────────────────────────────────────────────────────────
//
// Greedy longest-match. Walking the new line, we ask the point index which arcs pass through the
// current point, take the longest run that agrees with one of them (in either direction), and emit a
// reference to it. Where the new line joins or leaves an arc part-way, that arc is SPLIT at the point
// of divergence so the shared part stays shared — this is the case the weekly re-cut produces, and
// without it a one-stop truncation would duplicate an entire route.
//
// Splitting never rewrites the polylines that already reference the arc. A split records a forwarding
// entry instead, and `resolveArcIds` expands through it on the way out. So an arc id, once handed out,
// stays valid for the life of the store no matter how many times the arc is later subdivided.
//
// Arc ids are 1-BASED and SIGNED: a negative id means "this arc, reversed". Zero is not an arc, so the
// sign is free. Direction matters — two routes sharing a street in opposite directions reference the
// same arc with opposite signs.

/** A run of coordinates, flat [lat, lon, lat, lon, …], at least two points long. */
export type Arc = number[];

export type ArcStore = {
  /** Arc id (1-based) → its coordinates. Retired arcs (split since) are removed; their ids live on in
   *  `forwards` and are never reissued. */
  arcs: Map<number, Arc>;
  /** A split arc's id → the two ids it became, in its own forward order. Expanded on resolve. */
  forwards: Map<number, [number, number]>;
  nextId: number;
  /** "lat,lon" → the arcs passing through that point, and where. Rebuilt for an arc when it splits. */
  points: Map<string, { arc: number; at: number }[]>;
};

export function createArcStore(): ArcStore {
  return {
    arcs: new Map(),
    forwards: new Map(),
    points: new Map(),
    nextId: 1,
  };
}

const pointKey = (coords: number[], index: number) =>
  `${coords[index * 2]},${coords[index * 2 + 1]}`;

const pointCount = (coords: number[]) => coords.length / 2;

function indexArc(store: ArcStore, id: number): void {
  const arc = store.arcs.get(id)!;
  for (let at = 0; at < pointCount(arc); at++) {
    const key = pointKey(arc, at);
    const entries = store.points.get(key);
    if (entries) entries.push({ arc: id, at });
    else store.points.set(key, [{ arc: id, at }]);
  }
}

function unindexArc(store: ArcStore, id: number): void {
  const arc = store.arcs.get(id)!;
  for (let at = 0; at < pointCount(arc); at++) {
    const key = pointKey(arc, at);
    const entries = store.points.get(key);
    if (!entries) continue;
    const kept = entries.filter((entry) => entry.arc !== id);
    if (kept.length) store.points.set(key, kept);
    else store.points.delete(key);
  }
}

function addArc(store: ArcStore, coords: Arc): number {
  const id = store.nextId++;
  store.arcs.set(id, coords);
  indexArc(store, id);
  return id;
}

/**
 * Cut an arc in two at `at`, a point index strictly inside it. The original id is retired and forwards
 * to the pair, so every polyline already referencing it keeps working untouched.
 */
function splitArc(store: ArcStore, id: number, at: number): [number, number] {
  const arc = store.arcs.get(id)!;
  unindexArc(store, id);
  store.arcs.delete(id);
  const left = addArc(store, arc.slice(0, at * 2 + 2));
  const right = addArc(store, arc.slice(at * 2));
  store.forwards.set(id, [left, right]);
  return [left, right];
}

/** How many points from `from` the line and the arc agree for, walking the arc in `step` direction. */
function matchLength(
  line: number[],
  from: number,
  arc: Arc,
  at: number,
  step: 1 | -1,
): number {
  const lineLen = pointCount(line);
  const arcLen = pointCount(arc);
  let matched = 1;
  let lineAt = from + 1;
  let arcAt = at + step;
  while (lineAt < lineLen && arcAt >= 0 && arcAt < arcLen) {
    if (
      line[lineAt * 2] !== arc[arcAt * 2] ||
      line[lineAt * 2 + 1] !== arc[arcAt * 2 + 1]
    )
      break;
    matched++;
    lineAt++;
    arcAt += step;
  }
  return matched;
}

/**
 * Store a polyline, reusing every run of it already held. Returns its signed arc ids.
 *
 * `coords` is flat [lat, lon, …] in sequence order. Fewer than two points stores nothing: a single
 * point is not a line and has no segment to share.
 */
export function addPolyline(store: ArcStore, coords: number[]): number[] {
  const total = pointCount(coords);
  if (total < 2) return [];
  const out: number[] = [];
  let from = 0;

  while (from < total - 1) {
    // The longest agreement with anything already stored, starting where we are.
    let best: { arc: number; at: number; len: number; step: 1 | -1 } | null =
      null;
    for (const entry of store.points.get(pointKey(coords, from)) ?? []) {
      const arc = store.arcs.get(entry.arc);
      if (!arc) continue;
      for (const step of [1, -1] as const) {
        const len = matchLength(coords, from, arc, entry.at, step);
        if (len >= 2 && (!best || len > best.len))
          best = { arc: entry.arc, at: entry.at, step, len };
      }
    }

    if (best) {
      // Trim the arc to exactly the run we matched, so the shared part is one reference. A match that
      // starts or ends mid-arc is the weekly re-cut: same track, different endpoints.
      let id = best.arc;
      let at = best.at;
      const end = at + best.step * (best.len - 1);
      const lower = Math.min(at, end);
      const upper = Math.max(at, end);
      if (lower > 0) {
        const [, right] = splitArc(store, id, lower);
        id = right;
        at -= lower;
      }
      const arcLen = pointCount(store.arcs.get(id)!);
      const upperInArc = upper - lower;
      if (upperInArc < arcLen - 1) {
        const [left] = splitArc(store, id, upperInArc);
        id = left;
      }
      out.push(best.step === 1 ? id : -id);
      from += best.len - 1;
      continue;
    }

    // Nothing to reuse from here. Take a fresh run, stopping at the first point already known to the
    // store — that point is where a future match can begin, so the arc must end there rather than
    // drive through it.
    let to = from + 1;
    while (to < total - 1 && !store.points.has(pointKey(coords, to))) to++;
    out.push(addArc(store, coords.slice(from * 2, to * 2 + 2)));
    from = to;
  }

  return out;
}

/** Expand a signed arc id through any splits it has been through since it was issued. */
function expand(store: ArcStore, signed: number, into: number[]): void {
  const id = Math.abs(signed);
  const parts = store.forwards.get(id);
  if (!parts) {
    into.push(signed);
    return;
  }
  const [left, right] = parts;
  if (signed > 0) {
    expand(store, left, into);
    expand(store, right, into);
  } else {
    expand(store, -right, into);
    expand(store, -left, into);
  }
}

/** A polyline's arc ids as they stand now — split-forwarded, so they all name live arcs. */
export function resolveArcIds(store: ArcStore, ids: number[]): number[] {
  const out: number[] = [];
  for (const id of ids) expand(store, id, out);
  return out;
}

/**
 * Rebuild a polyline from arc ids that are already live — nothing is forwarded here.
 *
 * Separate from resolvePolyline so a READER needs only the arcs themselves: the store that wrote them,
 * with its point index and split history, is a build-time thing and several times the size. A reader
 * loads `id → coords` and joins.
 */
export function joinArcs(arcById: Map<number, Arc>, ids: number[]): number[] {
  const coords: number[] = [];
  for (const signed of ids) {
    const arc = arcById.get(Math.abs(signed));
    if (!arc) continue;
    const count = pointCount(arc);
    for (let i = 0; i < count; i++) {
      // Arcs meet end-to-end, so the joining point is already here from the previous arc.
      if (coords.length && i === 0) continue;
      const at = signed > 0 ? i : count - 1 - i;
      coords.push(arc[at * 2], arc[at * 2 + 1]);
    }
  }
  return coords;
}

/** Rebuild a polyline's coordinates from its arc ids. The inverse of addPolyline. */
export function resolvePolyline(store: ArcStore, ids: number[]): number[] {
  return joinArcs(store.arcs, resolveArcIds(store, ids));
}

/** Points held across every live arc — the store's real size, against the points it was given. */
export function storedPoints(store: ArcStore): number {
  let total = 0;
  for (const arc of store.arcs.values()) total += pointCount(arc);
  return total;
}
