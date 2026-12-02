import maplibregl from "maplibre-gl";
import { LAYERS } from "./map-layers";
import { ZIndexLayer } from "./z-index";

// Canonical MapLibre layer IDs, sorted ascending by ZIndexLayer tier:
// insertMapLayerBefore takes the first existing layer at or above a tier, which
// is the lowest only because of this order. Keep in sync with the ZIndexLayer
// enum.
const LAYER_TIERS: Array<[ZIndexLayer, string]> = [
  [ZIndexLayer.TRACK, LAYERS.railTrack.line],
  [ZIndexLayer.TRACK, LAYERS.tramTrack.line],
  [ZIndexLayer.POLYLINE, LAYERS.routes.line],
  [ZIndexLayer.POLYLINE_SELECTED, LAYERS.selectedRoute.line],
  [ZIndexLayer.POLYLINE_SELECTED, LAYERS.routeLabels.code],
  [ZIndexLayer.STOP, LAYERS.stops.circle],
  [ZIndexLayer.STOP_LABEL, LAYERS.stops.label],
];

// The lowest existing layer at or above `tier`, as `beforeId` for
// map.addLayer(). Undefined when none exists yet: the layer is appended on top.
export function insertMapLayerBefore(
  map: maplibregl.Map,
  tier: ZIndexLayer,
): string | undefined {
  for (const [layerTier, id] of LAYER_TIERS) {
    if (layerTier >= tier && map.getLayer(id)) return id;
  }
  return undefined;
}
