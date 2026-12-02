import maplibregl from "maplibre-gl";
import React from "react";
import { MapContext } from "../map/maps";

/** MapLibre's own attribution control (via its public IControl `onAdd`), parented in the FAB rail
 *  instead of a map corner: on mobile the bottom sheet covers the bottom-right corner at every snap, so
 *  phones showed no credit. `attributionControl: false` in maps.tsx stops the map adding a second one.
 *
 *  The basemap credit is the tile provider's own line, kept as asked. We add the timetable credit: the
 *  routes, stops and vehicles come from Victoria's GTFS/GTFS-R feeds, CC BY 4.0, whose dataset record
 *  says attribution is required. Named Transport Victoria, the brand riders know; the publisher field
 *  says Department of Transport and Planning, the stricter reading. The licence is named with its version
 *  and linked to the deed (CC BY 4.0 §3(a)(1)); title and source are optional in 4.0.
 *
 *  Not yet covered: the tram/rail track, SRL and Airport Rail geometry come from OpenStreetMap via
 *  Overpass, which "Data from OpenStreetMap" covers in substance but reads as a basemap credit.
 *  MapLibre's self-credit stays off: BSD-3-Clause wants its notice in documentation, not on the map.
 *
 *  We only undo side effects of the move: the corner margin and the inherited font (below). */
export function MapAttribution() {
  const { map } = React.useContext(MapContext);
  const hostRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const host = hostRef.current;
    if (!map || !host) return;
    // The constructor takes options as a default parameter, not merged, so anything not restated is lost:
    // customAttribution alone dropped `compact` (no ⓘ on desktop, wrong background). Both restated.
    // The control sorts attributions by string length, so the order in the line isn't ours to pick.
    // rel because target="_blank" without it gives the opened page a handle on this one.
    const control = new maplibregl.AttributionControl({
      compact: true,
      customAttribution: [
        '© Transport Victoria (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)',
      ],
    });
    const element = control.onAdd(map);
    // Their compact rule's `margin: 10px` is for a map corner; the rail spaces it, and the margin broke
    // bottom alignment with the locate button.
    element.style.margin = "0";
    // Their compact rule pins the ⓘ top-right, which floats above the text once the credit wraps (on a
    // phone). Move it to the bottom, level with the rail's buttons; their full-height 24px right padding
    // still keeps the text clear.
    const button = element.querySelector<HTMLElement>(
      ".maplibregl-ctrl-attrib-button",
    );
    if (button) {
      button.style.top = "auto";
      button.style.bottom = "0";
    }
    host.appendChild(element);
    return () => control.onRemove();
  }, [map]);

  return (
    <div
      // pointer-events-auto: the rail's containers are pointer-events-none. min-w-0 so the credit wraps
      // instead of the row overflowing; the locate button is shrink-0, so the squeeze lands here.
      className="pointer-events-auto min-w-0"
      ref={hostRef}
      // maplibre-gl.css sets the control's font on `.maplibregl-map`, not on the control, so outside the
      // map it inherited our font and size. Restating their rule puts it back to stock.
      style={{
        font: '12px/20px "Helvetica Neue", Arial, Helvetica, sans-serif',
      }}
    />
  );
}
