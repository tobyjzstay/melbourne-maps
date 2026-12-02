import { RouteId } from "@/generated/route-ids";

const Z_INDEX_BUFFER = 10000;

// Tiebreaker so vehicle markers stack by route (RouteId order: mode, then route
// number) rather than by vehicle id, which is non-numeric, and so 0, for buses.
const ROUTE_Z_ORDER: Map<string, number> = new Map(
  Object.values(RouteId).map((id, i) => [id, i]),
);
export function routeZOrder(routeId: string): number {
  return ROUTE_Z_ORDER.get(routeId) ?? ROUTE_Z_ORDER.size;
}

// Ordered low → high: getZIndex stacks by member position.
export enum ZIndexLayer {
  TRACK,
  POLYLINE,
  POLYLINE_SELECTED,
  STOP,
  STOP_LABEL,
  MARKER_STALE,
  MARKER,
}

export function getZIndex(id: number, layer: ZIndexLayer) {
  return Z_INDEX_BUFFER * (layer + 1) - id;
}
