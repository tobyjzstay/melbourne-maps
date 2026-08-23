import maplibregl from "maplibre-gl";
import { LAYERS } from "./map-layers";
import { ZIndexLayer } from "./z-index";

// Canonical MapLibre layer IDs, kept sorted ascending by ZIndexLayer tier.
// insertMapLayerBefore() scans this list in order to find the first existing
// layer at or above a requested tier, which becomes the `beforeId` argument to
// map.addLayer(). The ascending sort is what makes "first match" the *lowest*
// qualifying layer — keep this list in sync with the ZIndexLayer enum order.
// z-ordering is driven by the ZIndexLayer enum, not by scattered magic strings.
const LAYER_TIERS: Array<[ZIndexLayer, string]> = [
  [ZIndexLayer.TRACK, LAYERS.railTrack.service],
  [ZIndexLayer.TRACK, LAYERS.railTrack.line],
  [ZIndexLayer.TRACK, LAYERS.tramTrack.line],
  [ZIndexLayer.POLYLINE, LAYERS.routes.line],
  [ZIndexLayer.POLYLINE_SELECTED, LAYERS.selectedRoute.line],
  [ZIndexLayer.POLYLINE_SELECTED, LAYERS.routeLabels.code],
  [ZIndexLayer.STOP, LAYERS.stops.circle],
  [ZIndexLayer.STOP_LABEL, LAYERS.stops.label],
];

// Returns the ID of the lowest existing MapLibre layer at or above `tier`,
// for use as `beforeId` in map.addLayer(). Returns undefined when no such
// layer exists yet — new layer is then appended on top of the current stack.
export function insertMapLayerBefore(
  map: maplibregl.Map,
  tier: ZIndexLayer,
): string | undefined {
  for (const [layerTier, id] of LAYER_TIERS) {
    if (layerTier >= tier && map.getLayer(id)) return id;
  }
  return undefined;
}
