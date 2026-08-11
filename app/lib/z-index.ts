import { RouteId } from "@/generated/route-ids";

const Z_INDEX_BUFFER = 10000;

// Stable per-route stacking order: each route's index in the generated RouteId
// enum (ordered by mode then route number). Used as the getZIndex tiebreaker so
// vehicle markers stack consistently by route rather than by arbitrary vehicle
// id (which is non-numeric — and thus 0 — for buses). Unknown routes stack last.
const ROUTE_Z_ORDER: Map<string, number> = new Map(
  Object.values(RouteId).map((id, i) => [id, i]),
);
export function routeZOrder(routeId: string): number {
  return ROUTE_Z_ORDER.get(routeId) ?? ROUTE_Z_ORDER.size;
}

// Ordered low → high stacking; getZIndex turns a layer + id into a z-index, so
// "tracks beneath routes beneath vehicles" is enforced here, not by magic numbers.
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
