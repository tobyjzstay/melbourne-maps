import React from "react";
import { COLORS, STROKE } from "./constants";
import { shapeFingerprint } from "./lib/variants";
import { MapContext } from "./maps";
import { getZIndex, ZIndexLayer } from "./util";

// Draws the whole tram network as one green overlay. Every route shape is drawn
// once per unique geometry — deduped by fingerprint so PTV's re-issued and
// variant shapes don't stack — in the tram network colour. Strokes are opaque
// so the many remaining overlaps render seamlessly as a single line. Built once
// on first activation, then just toggled (mirrors TrackLayout).
export function TramNetwork() {
  const { map, shapesMap, networkModes } = React.useContext(MapContext);
  const linesRef = React.useRef<google.maps.Polyline[]>([]);
  const builtRef = React.useRef(false);
  const active = networkModes.has("tram");

  React.useEffect(() => {
    if (!map || !shapesMap) return;
    if (!active) {
      linesRef.current.forEach((line) => line.setVisible(false));
      return;
    }

    if (!builtRef.current) {
      const seen = new Set<string>();
      shapesMap.forEach((coords) => {
        if (coords.length === 0) return;
        const fp = shapeFingerprint(coords);
        if (seen.has(fp)) return; // skip re-issued / duplicate geometry
        seen.add(fp);
        const path = coords
          .slice()
          .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
          .map((s) => ({ lat: s.shape_pt_lat, lng: s.shape_pt_lon }));
        linesRef.current.push(
          new google.maps.Polyline({
            map,
            path,
            strokeColor: COLORS.defaultTram,
            strokeOpacity: 1,
            strokeWeight: STROKE.route,
            clickable: false,
            zIndex: getZIndex(0, ZIndexLayer.POLYLINE),
          }),
        );
      });
      builtRef.current = true;
    }

    linesRef.current.forEach((line) => line.setVisible(true));
  }, [map, shapesMap, active]);

  return null;
}
