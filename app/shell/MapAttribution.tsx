import maplibregl from "maplibre-gl";
import React from "react";
import { MapContext } from "../map/maps";

/** MapLibre's OWN attribution control, parented in the FAB rail instead of in the map's corner.
 *
 *  Not a re-implementation of it: `onAdd` hands back the control's element, so this is the same compact
 *  ⓘ that expands to "MapLibre | OpenFreeMap © OpenMapTiles Data from OpenStreetMap" — the same glyph,
 *  the same collapse behaviour, and the same text assembled from the sources' own TileJSON. Only its
 *  parent changes.
 *
 *  Which is the whole reason this component exists: MapLibre's corner containers live inside the map, and
 *  on mobile the bottom sheet covers the bottom-right one at every snap, so the app showed no credit at
 *  all on a phone. The rail already knows where the sheet and the panels are on each layout. See
 *  `attributionControl: false` in maps.tsx, which stops the map adding a second one.
 *
 *  Two small things we impose, both to undo consequences of the move rather than to restyle it: its
 *  corner margin, and the font it used to inherit from the map element. See below. */
export function MapAttribution() {
  const { map } = React.useContext(MapContext);
  const hostRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const host = hostRef.current;
    if (!map || !host) return;
    // Default options on purpose — this is the control the map would have added itself.
    const control = new maplibregl.AttributionControl();
    const element = control.onAdd(map);
    // Their compact rule carries `margin: 10px` for sitting in a map corner; the rail does the spacing
    // now, so drop it — otherwise it double-spaces and stops bottom-aligning with the locate button.
    element.style.margin = "0";
    host.appendChild(element);
    // onRemove() detaches the element and drops the control's map listeners.
    return () => control.onRemove();
  }, [map]);

  return (
    <div
      // pointer-events-auto because the rail's containers are pointer-events-none, and the ⓘ has to be
      // clickable and its links followable.
      className="pointer-events-auto"
      ref={hostRef}
      // The control's type comes from `.maplibregl-map`, not from its own rules — maplibre-gl.css sets
      // `font: 12px/20px Helvetica Neue,Arial,Helvetica,sans-serif` on the map element and
      // `.maplibregl-ctrl-attrib` declares no font at all. Parenting it outside the map therefore left it
      // inheriting OUR font at OUR base size, which read as a bespoke oversized bar filling the bottom
      // edge rather than their compact credit. Restating their one rule here puts it back to stock.
      style={{
        font: '12px/20px "Helvetica Neue", Arial, Helvetica, sans-serif',
      }}
    />
  );
}
