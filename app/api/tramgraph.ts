import { LatLng, OsmNode, RouteResult, TramTracks } from "@/types/tramtracks";
import { getTramTracks } from "./osmtracks";

// Beyond this turn deviation (degrees from straight-through) a move counts as a
// near-reversal — physically impossible through a facing point. We don't forbid
// it outright (some termini require reversing); we make it a last resort.
const REVERSAL_THRESHOLD_DEG = 135;
const REVERSAL_PENALTY_M = 100_000;
// At a node that is NOT a switch, a tram may only continue roughly straight onto
// a *different* way — that's the same physical track which OSM has split across
// several ways. A sharper turn would mean diverging onto a crossing track, which
// is impossible without a switch (point), so we disallow it. This stops the
// router from turning 90° where two tracks merely cross.
const STRAIGHT_THRESHOLD_DEG = 40;
const DEFAULT_SPEED_KMH = 25;

type Edge = { to: number; len: number; mps: number; way: number };
type Graph = { tracks: TramTracks; adj: Map<number, Edge[]> };

let graphCache: Graph | null = null;
let graphPending: Promise<Graph> | null = null;

async function getGraph(): Promise<Graph> {
  if (graphCache) return graphCache;
  if (graphPending) return graphPending;

  graphPending = (async () => {
    const tracks = await getTramTracks();
    const adj = new Map<number, Edge[]>();
    const add = (a: number, b: number, len: number, mps: number, way: number) => {
      let list = adj.get(a);
      if (!list) adj.set(a, (list = []));
      list.push({ to: b, len, mps, way });
    };

    for (const way of tracks.ways) {
      const mps = ((way.maxspeed ?? DEFAULT_SPEED_KMH) * 1000) / 3600;
      for (let i = 0; i < way.nodes.length - 1; i++) {
        const a = tracks.nodes.get(way.nodes[i]);
        const b = tracks.nodes.get(way.nodes[i + 1]);
        if (!a || !b) continue;
        const len = haversine(a.lat, a.lon, b.lat, b.lon);
        if (way.forward) add(a.id, b.id, len, mps, way.id);
        if (way.backward) add(b.id, a.id, len, mps, way.id);
      }
    }

    graphCache = { tracks, adj };
    graphPending = null;
    return graphCache;
  })();

  return graphPending;
}

// Snap a click to the nearest node, then seed the whole node cluster within this
// radius *of that node* — capturing the opposite-direction parallel track so
// Dijkstra can pick either direction (no spurious loops to a faraway crossover),
// even when the click is well off the network.
const SNAP_RADIUS_M = 40;

export async function findRoute(from: LatLng, to: LatLng): Promise<RouteResult> {
  const graph = await getGraph();
  const startNodes = nodesNear(graph.tracks, from, SNAP_RADIUS_M);
  const endNodes = nodesNear(graph.tracks, to, SNAP_RADIUS_M);
  if (!startNodes.length || !endNodes.length)
    return { found: false, path: [], distance_m: 0, duration_s: 0 };
  return dijkstra(graph, startNodes, new Set(endNodes));
}

function dijkstra(
  graph: Graph,
  startNodes: number[],
  endSet: Set<number>,
): RouteResult {
  const { adj, tracks } = graph;
  const coord = (id: number) => tracks.nodes.get(id)!;

  const trivial = startNodes.find((s) => endSet.has(s));
  if (trivial !== undefined) {
    const n = coord(trivial);
    return {
      found: true,
      path: [{ lat: n.lat, lng: n.lon }],
      distance_m: 0,
      duration_s: 0,
    };
  }

  // Route over directed half-edges keyed by (from:to:way). Knowing both the
  // arrival heading and which way we're on lets us forbid turning onto a
  // crossing track at a plain (non-switch) shared node, while still following a
  // physical track that OSM has split across several ways.
  const dist = new Map<string, number>();
  const prev = new Map<string, string | null>();
  const heap = new MinHeap();

  for (const start of startNodes) {
    for (const e of adj.get(start) ?? []) {
      const key = `${start}:${e.to}:${e.way}`;
      if (e.len < (dist.get(key) ?? Infinity)) {
        dist.set(key, e.len);
        prev.set(key, null);
        heap.push(e.len, key);
      }
    }
  }

  let goal: string | null = null;
  while (heap.size > 0) {
    const { cost, key } = heap.pop()!;
    if (cost > (dist.get(key) ?? Infinity)) continue;
    const [u, v, wayIn] = key.split(":").map(Number);
    if (endSet.has(v)) {
      goal = key;
      break;
    }

    const headingIn = bearing(coord(u), coord(v));
    const vIsSwitch = tracks.nodes.get(v)?.isSwitch ?? false;
    for (const e of adj.get(v) ?? []) {
      if (e.to === u) continue; // straight back down the same segment
      const deviation = headingDiff(headingIn, bearing(coord(v), coord(e.to)));
      // A track-change (different way) is only physical at a switch, or when the
      // ways are near-collinear (one track split across several OSM ways).
      if (e.way !== wayIn && !vIsSwitch && deviation > STRAIGHT_THRESHOLD_DEG)
        continue;
      const penalty = deviation > REVERSAL_THRESHOLD_DEG ? REVERSAL_PENALTY_M : 0;
      const nk = `${v}:${e.to}:${e.way}`;
      const nc = cost + e.len + penalty;
      if (nc < (dist.get(nk) ?? Infinity)) {
        dist.set(nk, nc);
        prev.set(nk, key);
        heap.push(nc, nk);
      }
    }
  }

  if (!goal) return { found: false, path: [], distance_m: 0, duration_s: 0 };

  // Rebuild the node sequence from the half-edge chain.
  const keys: string[] = [];
  for (let k: string | null = goal; k; k = prev.get(k) ?? null) keys.push(k);
  keys.reverse();

  const nodeIds = [Number(keys[0].split(":")[0])];
  for (const k of keys) nodeIds.push(Number(k.split(":")[1]));

  const path: LatLng[] = [];
  let distance = 0;
  let duration = 0;
  for (let i = 0; i < nodeIds.length; i++) {
    const n = coord(nodeIds[i]);
    path.push({ lat: n.lat, lng: n.lon });
    if (i > 0) {
      const prevId = nodeIds[i - 1];
      const edge = adj.get(prevId)?.find((e) => e.to === nodeIds[i]);
      const segLen = edge
        ? edge.len
        : haversine(coord(prevId).lat, coord(prevId).lon, n.lat, n.lon);
      distance += segLen;
      duration += segLen / (edge?.mps ?? (DEFAULT_SPEED_KMH * 1000) / 3600);
    }
  }

  return {
    found: true,
    path,
    distance_m: Math.round(distance),
    duration_s: Math.round(duration),
  };
}

function nodesNear(tracks: TramTracks, point: LatLng, radius: number): number[] {
  // 1. nearest node to the click
  let nearest: OsmNode | null = null;
  let nearestD = Infinity;
  tracks.nodes.forEach((node) => {
    const d = haversine(point.lat, point.lng, node.lat, node.lon);
    if (d < nearestD) {
      nearestD = d;
      nearest = node;
    }
  });
  if (!nearest) return [];
  // 2. cluster around that node (grabs the parallel opposite-direction track)
  const anchor: OsmNode = nearest;
  const cluster: number[] = [];
  tracks.nodes.forEach((node) => {
    if (haversine(anchor.lat, anchor.lon, node.lat, node.lon) <= radius)
      cluster.push(node.id);
  });
  return cluster;
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function bearing(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(toRad(b.lat));
  const x =
    Math.cos(toRad(a.lat)) * Math.sin(toRad(b.lat)) -
    Math.sin(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.cos(dLon);
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/** Smallest angle between two headings, 0 (straight) … 180 (full reversal). */
function headingDiff(a: number, b: number) {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

type HeapItem = { cost: number; key: string };

class MinHeap {
  private items: HeapItem[] = [];
  get size() {
    return this.items.length;
  }
  push(cost: number, key: string) {
    const items = this.items;
    items.push({ cost, key });
    let i = items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (items[parent].cost <= items[i].cost) break;
      [items[parent], items[i]] = [items[i], items[parent]];
      i = parent;
    }
  }
  pop(): HeapItem | undefined {
    const items = this.items;
    if (items.length === 0) return undefined;
    const top = items[0];
    const last = items.pop()!;
    if (items.length > 0) {
      items[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let smallest = i;
        if (l < items.length && items[l].cost < items[smallest].cost) smallest = l;
        if (r < items.length && items[r].cost < items[smallest].cost) smallest = r;
        if (smallest === i) break;
        [items[smallest], items[i]] = [items[i], items[smallest]];
        i = smallest;
      }
    }
    return top;
  }
}
