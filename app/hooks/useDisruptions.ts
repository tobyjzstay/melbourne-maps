import React from "react";
import { Disruption } from "@/types/disruptions";
import { compareDisruptions } from "../lib/disruptions";

// Active disruptions plus lookups by the GTFS ids we render on, so a route row / stop / panel can ask
// "is this affected?" in O(1). Built from the `alerts` section of /api/sync, which unions the GTFS-R
// service alerts with the PTV Timetable API's disruptions (see app/api/sync/sections.ts).
export type DisruptionIndex = {
  all: Disruption[];
  byRouteId: Map<string, Disruption[]>;
  byRouteType: Map<number, Disruption[]>;
  byStopId: Map<string, Disruption[]>;
};

const EMPTY: DisruptionIndex = {
  all: [],
  byRouteId: new Map(),
  byStopId: new Map(),
  byRouteType: new Map(),
};

export const DisruptionsContext = React.createContext<DisruptionIndex>(EMPTY);

// Shared empty list so undisrupted selections all get the same reference.
export const NO_DISRUPTIONS: Disruption[] = [];

// Active disruptions informing a route and/or any of the given stops, deduped (an alert can name several).
// `stopIds` should include a platform's `parent_station` as well as its own id — rail alerts name the
// parent station (location_type=1), not the platform. Shared by the info panel + station panel.
export function collectDisruptions(
  index: DisruptionIndex,
  routeId: string | undefined,
  stopIds: (string | undefined)[],
): Disruption[] {
  const seen = new Set<string>();
  const out: Disruption[] = [];
  const push = (list: Disruption[] | undefined) => {
    for (const d of list ?? [])
      if (!seen.has(d.id)) {
        seen.add(d.id);
        out.push(d);
      }
  };
  if (routeId) push(index.byRouteId.get(routeId));
  for (const s of stopIds) if (s) push(index.byStopId.get(s));
  return out.length ? out : NO_DISRUPTIONS;
}

// A disruption is still relevant if it has no active window, or any window that hasn't ended yet — i.e.
// current OR upcoming (planned works are shown in advance). Only fully-past alerts are dropped.
// PTV's own `status` outranks its dates: about a tenth of the disruptions it calls "Current" carry a
// `to_date` that has already passed (an extended closure whose end date was never revised), and going by
// the window alone would drop them while PTV is still advertising them as live.
function isRelevant(d: Disruption, nowSec: number): boolean {
  if (d.status === "Current") return true;
  if (d.activePeriods.length === 0) return true;
  return d.activePeriods.some((p) => p.end == null || nowSec <= p.end);
}

function buildIndex(disruptions: Disruption[]): DisruptionIndex {
  const nowSec = Math.floor(Date.now() / 1000);
  // Keep current + upcoming, in display order — active first, newest first within each group. Every
  // per-route/per-stop list below is pushed in this order, so it carries through to the panel.
  const all = disruptions
    .filter((d) => isRelevant(d, nowSec))
    .sort((a, b) => compareDisruptions(a, b, nowSec));
  const byRouteId = new Map<string, Disruption[]>();
  const byStopId = new Map<string, Disruption[]>();
  const byRouteType = new Map<number, Disruption[]>();
  const push = <K>(m: Map<K, Disruption[]>, k: K, d: Disruption) => {
    const arr = m.get(k);
    if (arr) arr.push(d);
    else m.set(k, [d]);
  };
  for (const d of all) {
    for (const r of d.routeIds) push(byRouteId, r, d);
    for (const s of d.stopIds) push(byStopId, s, d);
    for (const t of d.routeTypes) push(byRouteType, t, d);
  }
  return { all, byRouteId, byStopId, byRouteType };
}

// Index the disruptions for lookup by route and stop. The fetching is NOT here: alerts are one
// section of /api/sync (see useSync), which holds them until the server says they moved — this used
// to poll the whole 211 KB feed every sixty seconds for data that changes a few times a day. The
// array identity is the signal, so an unchanged tick rebuilds nothing.
export function useDisruptions(disruptions: Disruption[]): DisruptionIndex {
  return React.useMemo(() => buildIndex(disruptions), [disruptions]);
}
