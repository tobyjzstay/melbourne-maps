import React from "react";
import { COLORS, MAP, STROKE } from "./constants";
import { shapeFingerprint } from "./lib/variants";
import { MapContext, TRAM_FEED } from "./maps";
import { getZIndex, simplifyPath, toPath, toleranceForZoom, ZIndexLayer } from "./util";

// Draws the whole tram network as one green overlay. Every route shape is drawn
// once per unique geometry — deduped by fingerprint so PTV's re-issued and
// variant shapes don't stack — in the tram network colour. Strokes are opaque
// so the many remaining overlaps render seamlessly as a single line. Built once
// on first activation, then just toggled (mirrors TrackLayout).
export function TramNetwork() {
  const { map, shapesMap, networkModes } = React.useContext(MapContext);
  const linesRef = React.useRef<{
    polyline: google.maps.Polyline;
    rawPath: google.maps.LatLngLiteral[];
    bounds: google.maps.LatLngBounds;
  }[]>([]);
  const builtRef = React.useRef(false);
  const active = networkModes.has(TRAM_FEED);

  React.useEffect(() => {
    if (!map || !shapesMap) return;
    if (!active) {
      linesRef.current.forEach(({ polyline }) => polyline.setVisible(false));
      return;
    }

    if (!builtRef.current) {
      const zoom = map.getZoom() ?? MAP.zoom;
      const tolerance = toleranceForZoom(zoom);
      const seen = new Set<string>();
      shapesMap.forEach((coords) => {
        if (coords.length === 0) return;
        const fp = shapeFingerprint(coords);
        if (seen.has(fp)) return;
        seen.add(fp);
        const rawPath = toPath(coords);
        const path = simplifyPath(rawPath, tolerance);
        const bounds = new google.maps.LatLngBounds();
        rawPath.forEach((p) => bounds.extend(p));
        linesRef.current.push({
          rawPath,
          bounds,
          polyline: new google.maps.Polyline({
            map,
            path,
            strokeColor: COLORS.defaultTram,
            strokeOpacity: 1,
            strokeWeight: STROKE.route,
            clickable: false,
            zIndex: getZIndex(0, ZIndexLayer.POLYLINE),
          }),
        });
      });
      builtRef.current = true;
    }

    linesRef.current.forEach(({ polyline }) => polyline.setVisible(true));
  }, [map, shapesMap, active]);

  // Re-path in-viewport network lines each time the map settles.
  React.useEffect(() => {
    if (!map || !active) return;
    const repath = () => {
      if (linesRef.current.length === 0) return;
      const viewport = map.getBounds();
      const tolerance = toleranceForZoom(map.getZoom() ?? MAP.zoom);
      linesRef.current.forEach(({ polyline, rawPath, bounds }) => {
        if (viewport && !viewport.intersects(bounds)) return;
        polyline.setPath(simplifyPath(rawPath, tolerance));
      });
    };
    repath(); // apply immediately when overlay becomes active
    const listener = map.addListener("idle", repath);
    return () => listener.remove();
  }, [map, active]);

  return null;
}
