import maplibregl from "maplibre-gl";
import React from "react";
import { MapContext } from "../map/maps";

/** MapLibre's OWN attribution control, parented in the FAB rail instead of in the map's corner.
 *
 *  NOT a reimplementation: `onAdd` is their public IControl method and hands back the control's own
 *  element, so everything below the `appendChild` is theirs — the ⓘ glyph, the expand/collapse, the
 *  text, assembled from the sources' own TileJSON. We construct it ourselves for one reason: WHERE it
 *  goes. `addControl` only takes the four map corners, all of which are inside the map container, and on
 *  mobile the bottom sheet covers the bottom-right one at every snap — so the app showed no credit at
 *  all on a phone. The rail already knows where the sheet and the panels are on each layout. See
 *  `attributionControl: false` in maps.tsx, which stops the map adding a second one.
 *
 *  WHAT IT SHOWS is otherwise left alone: "OpenFreeMap © OpenMapTiles Data from OpenStreetMap", exactly
 *  as the tile provider asks for it. © OpenMapTiles and OpenStreetMap are required (the schema, and the
 *  data under ODbL); OpenFreeMap's own terms call their part optional, but they serve the planet for
 *  free and it is the only thing they ask, so it stays.
 *
 *  WHAT IT ADDS is the timetable. The map's own TileJSON can only credit the BASEMAP, and everything
 *  drawn on top of it — every route, stop, timetable and live vehicle — comes from Victoria's GTFS and
 *  GTFS-Realtime feeds, which are CC BY 4.0 and whose dataset record answers "use allowed without
 *  attribution" with No. So the credit is required, and there was nowhere else on screen carrying it.
 *
 *  Named as Transport Victoria, the brand the data is published under and the one a rider recognises.
 *  The dataset's own publisher field says Department of Transport and Planning, so that is the stricter
 *  reading of "credit the licensor" — swap it back if that ever matters more than legibility.
 *
 *  The licence is named WITH its version and linked to the deed, which is what CC's own attribution
 *  guidance asks for: the version is part of the licence's identity (3.0 and 4.0 differ, not least in
 *  4.0 making the title optional), and CC BY 4.0 §3(a)(1) requires the licence notice and a link to it
 *  so far as reasonably practicable. Title and source are the parts dropped here — 4.0 makes the title
 *  optional, and a map credit is exactly the "medium and means" the guidance says to suit.
 *
 *  NOT yet covered here: the tram/rail track geometry, the SRL and the Airport Rail alignments are built
 *  from OpenStreetMap via Overpass, a separate use from the basemap tiles. "Data from OpenStreetMap" is
 *  already in the line above, so the credit exists in substance, but it reads as a basemap credit.
 *
 *  MapLibre's own self-credit stays removed — it is not a source credit at all, and BSD-3-Clause asks
 *  for its notice in "the documentation and/or other materials", not on the map. Nothing else carries
 *  that notice today; an About/licences page is its proper home if one ever appears.
 *
 *  Two things we impose, both to undo consequences of the move rather than to restyle it: its corner
 *  margin, and the font it used to inherit from the map element. See below. */
export function MapAttribution() {
  const { map } = React.useContext(MapContext);
  const hostRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const host = hostRef.current;
    if (!map || !host) return;
    // Their defaults are `{compact: true, customAttribution: '<a href="https://maplibre.org/">MapLibre</a>'}`
    // and the constructor takes them as a DEFAULT PARAMETER rather than merging them —
    // `constructor(options = defaultAttributionControlOptions)` — so an options object replaces the lot
    // and anything not restated is silently lost. Passing customAttribution by itself therefore dropped
    // `compact` too, which left the control in its responsive mode: no ⓘ at desktop widths, and the wide
    // form's translucent background in place of the compact pill's. Both are restated here, so the only
    // differences from stock are the timetable credit and the absent MapLibre self-credit.
    //
    // WHERE it lands in the line is not ours to pick: the control sorts every attribution by string
    // LENGTH (`sort((a, b) => a.length - b.length)`), so this sat after the basemap credits while it
    // carried a "Timetable data" prefix and a link to the portal, and moved in front of them when both
    // came off. Nothing to fix — just don't write a comment promising an order.
    //
    // Only the LICENCE is linked: CC BY needs the licence reachable, while the licensor's portal is not
    // something the credit has to carry. rel is set because target="_blank" without it leaves the
    // opened page a handle on this one.
    const control = new maplibregl.AttributionControl({
      compact: true,
      customAttribution: [
        '© Transport Victoria (<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>)',
      ],
    });
    const element = control.onAdd(map);
    // Their compact rule carries `margin: 10px` for sitting in a map corner; the rail does the spacing
    // now, so drop it — otherwise it double-spaces and stops bottom-aligning with the locate button.
    element.style.margin = "0";
    // Their compact rule pins the ⓘ to the pill's TOP right (`position: absolute; right: 0; top: 0`),
    // which is the same corner while the credit is one line and the wrong one the moment it wraps — as
    // it does on a phone, where the pill is two lines and the ⓘ ended up floating above the text. Move
    // it to the bottom edge, level with the rail's other buttons. The 24px of right-hand padding their
    // rule reserves is full-height, so the text still wraps clear of it.
    const button = element.querySelector<HTMLElement>(
      ".maplibregl-ctrl-attrib-button",
    );
    if (button) {
      button.style.top = "auto";
      button.style.bottom = "0";
    }
    host.appendChild(element);
    // onRemove() detaches the element and drops the control's map listeners.
    return () => control.onRemove();
  }, [map]);

  return (
    <div
      // pointer-events-auto because the rail's containers are pointer-events-none, and the ⓘ has to be
      // clickable and its links followable.
      // min-w-0 so this is the flex item that gives way when the rail is wider than the space it has:
      // the credit wraps to another line, rather than the row overflowing the screen edge. The locate
      // button is shrink-0, so the squeeze lands here and never on it.
      className="pointer-events-auto min-w-0"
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
