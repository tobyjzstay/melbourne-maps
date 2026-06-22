import { COLORS } from "@/app/constants";

/**
 * A white-cased coloured polyline (route line, routing path, …). Returns
 * [casing, core]; the casing sits one z-index below the core.
 */
export function createCasedLine(
  map: google.maps.Map,
  path: google.maps.LatLngLiteral[],
  opts: {
    color: string;
    core: number;
    casing: number;
    zIndex: number;
    visible?: boolean;
    casingOpacity?: number;
  },
): [google.maps.Polyline, google.maps.Polyline] {
  const casing = new google.maps.Polyline({
    map,
    path,
    strokeColor: COLORS.white,
    strokeWeight: opts.casing,
    strokeOpacity: opts.casingOpacity ?? 1,
    visible: opts.visible ?? true,
    zIndex: opts.zIndex - 1,
  });
  const core = new google.maps.Polyline({
    map,
    path,
    strokeColor: opts.color,
    strokeWeight: opts.core,
    visible: opts.visible ?? true,
    zIndex: opts.zIndex,
  });
  return [casing, core];
}

/** AdvancedMarkerElement from a DOM element. */
export function createDomMarker(
  map: google.maps.Map,
  position: google.maps.LatLngLiteral,
  content: HTMLElement,
  zIndex: number,
) {
  return new google.maps.marker.AdvancedMarkerElement({
    map,
    position,
    content,
    zIndex,
  });
}
