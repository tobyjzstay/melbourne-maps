import { LabelSpec } from "./route-labels";

// Screen-space label merging. The corridor pass decides which routes share a line (exact geometry); this
// decides which labels collide at the current zoom and merges them into one box row. Collision is a
// pixel fact, so this reruns on every pan/zoom and merged labels split as parallel tracks gain screen
// space.
//
// Anchors are sampled along each corridor at a fixed screen spacing, then anchors whose rendered label
// boxes overlap are greedily merged; code sets are unioned (deduped by box identity), sorted by z, and
// capped.

// z = order weight for merged codes. `routeId` lets a click on a chip resolve to its line: under a
// merged label the lines overlap, so clicking the line itself can't pick between them.
export type LabelEntry = { routeId: string; spec: LabelSpec; z: number };
export type LabelItem = {
  bbox: [number, number, number, number]; // [minLon, minLat, maxLon, maxLat] for viewport culling
  coords: [number, number][]; // [lon, lat]
  entries: LabelEntry[];
  // The label family (see labelFamily); only the same family merges. Not route_type, which split a
  // shared rail corridor into a metro and a V/Line label at one anchor, and the collision pass dropped
  // one.
  type: string;
};
export type PlacedLabel = {
  lat: number;
  lon: number;
  rotate: number;
  // Parallel to `specs`: chip N belongs to routeIds[N].
  routeIds: string[];
  specs: LabelSpec[];
};

type Screen = { x: number; y: number };

// Icon rotation (degrees CW) reading along a segment, for icon-rotation-alignment "map": the bearing a→b
// minus 90°, normalised to (-90, 90] so the label is never upside down (no keep-upright for point
// placement).
function labelRotation(a: [number, number], b: [number, number]): number {
  const latMid = (((a[1] + b[1]) / 2) * Math.PI) / 180;
  const bearing =
    (Math.atan2((b[0] - a[0]) * Math.cos(latMid), b[1] - a[1]) * 180) / Math.PI;
  let r = (((bearing - 90) % 180) + 180) % 180; // → [0, 180)
  if (r > 90) r -= 180; // → (-90, 90]
  return r;
}

// Orientation is an undirected axis (mod 180°): 89° and -89° are 2° apart, not 178°.
function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 180;
  return d > 90 ? 180 - d : d;
}
export type LayoutOpts = {
  bounds: { h: number; w: number }; // canvas size in CSS px
  maxBendDeg: number; // drop a label if the line bends more than this across its width
  maxSlots: number; // cap on codes in one merged label
  mergeAngleDeg: number; // only merge labels whose orientations differ by less than this
  pad: number; // viewport margin (px) so labels near the edge still place
  sizeOf: (count: number) => { h: number; w: number }; // rendered label box size for `count` codes
  spacingPx: number; // how far apart labels repeat along a line
};

const specKey = (s: LabelSpec) => `${s.code}|${s.bg}|${s.text}`;

export function layoutLabels(
  items: LabelItem[],
  project: (c: [number, number]) => Screen,
  opts: LayoutOpts,
): PlacedLabel[] {
  const {
    spacingPx,
    maxSlots,
    pad,
    bounds,
    sizeOf,
    mergeAngleDeg,
    maxBendDeg,
  } = opts;
  const onScreen = (p: Screen) =>
    p.x >= -pad &&
    p.x <= bounds.w + pad &&
    p.y >= -pad &&
    p.y <= bounds.h + pad;

  // 1. Anchors every `spacingPx` along each corridor in screen space, each with the local bearing (to
  //    rotate the label) and host segment (to fit-check the curve).
  type Anchor = {
    entries: LabelEntry[];
    item: LabelItem;
    lat: number;
    lon: number;
    rotate: number;
    seg: number;
    type: string;
    x: number;
    y: number;
  };
  const anchors: Anchor[] = [];
  for (const it of items) {
    if (it.entries.length === 0 || it.coords.length < 2) continue;
    let placed = 0;
    let acc = 0;
    let next = spacingPx / 2;
    let prev = project(it.coords[0]);
    for (let i = 1; i < it.coords.length; i++) {
      const cur = project(it.coords[i]);
      const dx = cur.x - prev.x;
      const dy = cur.y - prev.y;
      const L = Math.hypot(dx, dy);
      const rotate = labelRotation(it.coords[i - 1], it.coords[i]);
      while (L > 0 && next <= acc + L) {
        const t = (next - acc) / L;
        const p = { x: prev.x + dx * t, y: prev.y + dy * t };
        if (onScreen(p)) {
          anchors.push({
            x: p.x,
            y: p.y,
            lon:
              it.coords[i - 1][0] + (it.coords[i][0] - it.coords[i - 1][0]) * t,
            lat:
              it.coords[i - 1][1] + (it.coords[i][1] - it.coords[i - 1][1]) * t,
            rotate,
            type: it.type,
            item: it,
            seg: i,
            entries: it.entries,
          });
          placed++;
        }
        next += spacingPx;
      }
      acc += L;
      prev = cur;
    }
    // A corridor shorter than the sampling step still deserves one label if it's on screen.
    if (placed === 0) {
      const j = Math.floor(it.coords.length / 2);
      const mid = it.coords[j];
      const p = project(mid);
      if (onScreen(p))
        anchors.push({
          x: p.x,
          y: p.y,
          lon: mid[0],
          lat: mid[1],
          rotate: labelRotation(
            it.coords[Math.max(0, j - 1)],
            it.coords[Math.min(it.coords.length - 1, j + 1)],
          ),
          type: it.type,
          item: it,
          seg: Math.max(1, j),
          entries: it.entries,
        });
    }
  }

  // 2. Greedily merge anchors whose boxes overlap: a new anchor joins the first cluster it overlaps
  //    (found via a spatial-hash grid), else seeds its own.
  type Cluster = {
    entries: LabelEntry[];
    item: LabelItem;
    keys: Set<string>;
    lat: number;
    lon: number;
    rotate: number;
    seg: number;
    type: string;
    x: number;
    y: number;
  };
  const clusters: Cluster[] = [];
  const CELL = 128;
  const grid = new Map<string, Cluster[]>();
  const overlaps = (ax: number, ay: number, an: number, c: Cluster) => {
    const a = sizeOf(an);
    const b = sizeOf(c.entries.length);
    return (
      Math.abs(ax - c.x) <= (a.w + b.w) / 2 + 1 &&
      Math.abs(ay - c.y) <= (a.h + b.h) / 2 + 1
    );
  };
  for (const an of anchors) {
    const cx = Math.floor(an.x / CELL);
    const cy = Math.floor(an.y / CELL);
    let hit: Cluster | null = null;
    scan: for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const c of grid.get(`${cx + dx}:${cy + dy}`) ?? [])
          if (
            c.type === an.type &&
            angleDiff(an.rotate, c.rotate) < mergeAngleDeg &&
            overlaps(an.x, an.y, an.entries.length, c)
          ) {
            hit = c;
            break scan;
          }
    if (hit) {
      for (const e of an.entries)
        if (!hit.keys.has(specKey(e.spec))) {
          hit.keys.add(specKey(e.spec));
          hit.entries.push(e);
        }
    } else {
      const c: Cluster = {
        x: an.x,
        y: an.y,
        lon: an.lon,
        lat: an.lat,
        rotate: an.rotate,
        type: an.type,
        item: an.item,
        seg: an.seg,
        entries: [...an.entries],
        keys: new Set(an.entries.map((e) => specKey(e.spec))),
      };
      clusters.push(c);
      const key = `${cx}:${cy}`;
      (grid.get(key) ?? grid.set(key, []).get(key)!).push(c);
    }
  }

  // 3. Fit check + emit: keep a label only if the seed corridor's line reaches ±halfWidth from the
  //    anchor on both sides, bending by no more than maxBendDeg.
  const dist = (a: Screen, b: Screen) => Math.hypot(a.x - b.x, a.y - b.y);
  // Orientation of the line `target` px from the anchor, or null if it ends first (dir +1 toward the
  // segment's far end, -1 toward its near end).
  const reachOri = (
    coords: [number, number][],
    seg: number,
    dir: 1 | -1,
    ax: number,
    ay: number,
    target: number,
  ): number | null => {
    let cur: Screen = { x: ax, y: ay };
    let acc = 0;
    if (dir === 1) {
      for (let idx = seg; idx < coords.length; idx++) {
        const v = project(coords[idx]);
        const d = dist(cur, v);
        if (acc + d >= target)
          return labelRotation(coords[idx - 1], coords[idx]);
        acc += d;
        cur = v;
      }
    } else {
      for (let idx = seg - 1; idx >= 0; idx--) {
        const v = project(coords[idx]);
        const d = dist(cur, v);
        if (acc + d >= target)
          return labelRotation(coords[idx], coords[idx + 1]);
        acc += d;
        cur = v;
      }
    }
    return null;
  };

  const out: PlacedLabel[] = [];
  for (const c of clusters) {
    const entries = c.entries.sort((a, b) => a.z - b.z).slice(0, maxSlots);
    const specs = entries.map((e) => e.spec);
    const halfW = sizeOf(specs.length).w / 2;
    const right = reachOri(c.item.coords, c.seg, 1, c.x, c.y, halfW);
    const left = reachOri(c.item.coords, c.seg, -1, c.x, c.y, halfW);
    if (right === null || left === null) continue; // not enough width along the line
    if (angleDiff(left, right) > maxBendDeg) continue; // too sharp a curve to sit a rigid box on
    out.push({
      lon: c.lon,
      lat: c.lat,
      rotate: c.rotate,
      specs,
      routeIds: entries.map((e) => e.routeId),
    });
  }
  return out;
}
