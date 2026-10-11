import maplibregl from "maplibre-gl";
import React from "react";
import { COLORS, MAP, VEHICLES } from "../constants";
import {
  focusZoom,
  getFitOffset,
  hasMapRoom,
  useSheetHeight,
} from "../hooks/useLayoutMode";
import {
  LocationFix,
  stopFollowing,
  useLocation,
} from "../hooks/useGeolocation";
import { useDeviceHeading } from "../hooks/useDeviceHeading";
import { useUserCameraMove } from "../hooks/useUserCameraMove";
import { easeInOutQuad } from "../lib/ease";
import { insertMapLayerBefore } from "../lib/layer-order";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { ZIndexLayer } from "../lib/z-index";
import { MapContext, SelectedContext } from "./maps";

const SOURCE = SOURCES.userLocation;
const HALO = LAYERS.userLocation.halo;
const DOT = LAYERS.userLocation.dot;

// Metres per degree of latitude — a sphere's, which is within a fraction of a percent of the ellipsoid's
// at this scale and over a radius measured in tens of metres. Same conversion the station hulls use.
const METRES_PER_DEGREE = 111_320;


const EMPTY = {
  type: "FeatureCollection",
  features: [],
} as Parameters<maplibregl.GeoJSONSource["setData"]>[0];

// The dot and its halo at one instant. Rebuilt per animation frame (see the glide below): 64 points is
// nothing to regenerate, and it keeps the halo's radius tweening in step with the dot's position rather
// than stepping to the new accuracy while the dot is still on its way.
function features(fix: LocationFix) {
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Polygon", coordinates: [accuracyRing(fix)] },
      },
      {
        type: "Feature",
        properties: {},
        geometry: { type: "Point", coordinates: [fix.lon, fix.lat] },
      },
    ],
  } as Parameters<maplibregl.GeoJSONSource["setData"]>[0];
}

// The accuracy halo as a real polygon on the GROUND, not a circle-radius in pixels. The halo means
// "somewhere in here", which is a distance in metres, so it has to shrink as you zoom out and grow as you
// zoom in — a pixel radius would be right at one zoom and wrong at every other, and faking it needs the
// viewport's metres-per-pixel baked into a zoom expression that is only correct at one latitude.
function accuracyRing(fix: LocationFix, steps = 64) {
  const latRadius = fix.accuracy / METRES_PER_DEGREE;
  const lonRadius = latRadius / Math.cos((fix.lat * Math.PI) / 180);
  const ring: [number, number][] = [];
  for (let step = 0; step <= steps; step++) {
    const angle = (step / steps) * 2 * Math.PI;
    ring.push([
      fix.lon + lonRadius * Math.cos(angle),
      fix.lat + latRadius * Math.sin(angle),
    ]);
  }
  return ring;
}

/** The "you are here" dot, its accuracy halo, and the camera that follows them.
 *
 *  Draws nothing until something arms the session (the mobile FAB — see LocateFab), so the map is
 *  unchanged for a user who never asks to be found.
 *
 *  Canvas layers rather than a DOM marker, like every other piece of map furniture here: the halo is a
 *  polygon in geographic space, which only the map can size honestly, and a canvas layer doesn't reflow
 *  on every pan. The consequence is that the dot sits UNDER the vehicle markers (DOM always paints above
 *  the canvas), which is the right way round anyway — a tram you might catch matters more than a dot
 *  centred under your own thumb. */
export function UserLocation() {
  const { map } = React.useContext(MapContext);
  const { fix, following, headingUp } = useLocation();
  const { heading } = useDeviceHeading();
  // Whether the vehicle follow has the camera. When a vehicle is selected AND being followed it frames
  // the pair of us together (see useVehicleFollow), so this stands down rather than fighting it for the
  // camera — that fight was the bug: with both armed, the map flicked between the two every second.
  const { autoFocus, selected } = React.useContext(SelectedContext);
  const vehicleOwnsCamera = autoFocus && !!selected?.vehicle;
  // The sheet's current settled snap height: re-centre when it changes (the sheet dragged from half to
  // peek opens up map to the south), the same way a followed vehicle does. getFitOffset reads it.
  const sheetHeight = useSheetHeight();

  // Add the source and its two layers ONCE — keyed on the map alone, never on the fix, so a position
  // update sets data (below) instead of tearing the layers down and rebuilding them every second.
  React.useEffect(() => {
    if (!map || map.getSource(SOURCE)) return;
    map.addSource(SOURCE, { type: "geojson", data: EMPTY });
    // Both above everything else the canvas draws (there is no layer at the MARKER tier, so these are
    // appended on top) — the dot is about the person holding the phone, so nothing should cover it.
    map.addLayer(
      {
        id: HALO,
        type: "fill",
        source: SOURCE,
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: {
          "fill-color": COLORS.location,
          "fill-opacity": MAP.location.haloOpacity,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.MARKER),
    );
    map.addLayer(
      {
        id: DOT,
        type: "circle",
        source: SOURCE,
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": MAP.location.dot,
          "circle-color": COLORS.location,
          "circle-stroke-width": MAP.location.ring,
          "circle-stroke-color": COLORS.white,
        },
      },
      insertMapLayerBefore(map, ZIndexLayer.MARKER),
    );
    return () => {
      // The map may already be gone: map.remove() drops its style, and every getLayer/getSource below
      // reads through it, so they throw on a torn-down map. That happens in dev — editing maps.tsx
      // re-runs the init effect, which removes the old map while this layer's cleanup is still pending —
      // and the throw made Fast Refresh do a full reload, after which the vehicle markers animated
      // against the dead map and filled the console. getStyle() is the safe question to ask: it returns
      // undefined rather than throwing when there is no style left to remove anything from.
      if (!map.getStyle()) return;
      for (const layer of [DOT, HALO])
        if (map.getLayer(layer)) map.removeLayer(layer);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  // Where the dot is DRAWN, which trails the newest fix while the glide plays it out. Kept in a ref
  // rather than state: it changes 60 times a second and nothing renders from it.
  const drawn = React.useRef<LocationFix | null>(null);

  // Glide to each new fix instead of teleporting — the same animation the vehicle markers use, down to
  // the duration (VEHICLES.animationMs) and the curve (easeInOutQuad), because it is the same problem: a
  // position that arrives about once a second, drawn continuously. It also has to be the same numbers as
  // the follow camera below, or the camera arrives first and the dot drifts into the centre after it.
  React.useEffect(() => {
    const source = map?.getSource(SOURCE) as maplibregl.GeoJSONSource | null;
    if (!source) return;
    if (!fix) {
      // Disarmed: drop the trail too, so re-arming starts at the new fix instead of gliding across town
      // from wherever the dot was when it was switched off.
      drawn.current = null;
      source.setData(EMPTY);
      return;
    }
    const from = drawn.current;
    if (!from) {
      // First fix of a session — there is nowhere to glide FROM, so appear at it.
      drawn.current = fix;
      source.setData(features(fix));
      return;
    }
    const startTime = performance.now();
    let frame = requestAnimationFrame(function step(now: number) {
      const progress = Math.min((now - startTime) / VEHICLES.animationMs, 1);
      const eased = easeInOutQuad(progress);
      const at = {
        accuracy: from.accuracy + (fix.accuracy - from.accuracy) * eased,
        lat: from.lat + (fix.lat - from.lat) * eased,
        lon: from.lon + (fix.lon - from.lon) * eased,
      };
      drawn.current = at;
      source.setData(features(at));
      if (progress < 1) frame = requestAnimationFrame(step);
    });
    // A fix arriving mid-glide cancels this one and starts from wherever the dot had got to (`drawn`),
    // so the two never fight over the source — at 1Hz with a 1s glide they overlap constantly.
    return () => cancelAnimationFrame(frame);
  }, [map, fix]);

  // Follow the fix while armed. The session's first move is a focus gesture (zoom in, like selecting a
  // vehicle); every later fix just pans, so walking down the street slides the map rather than restaging
  // it. Re-arming after a pan (the button pressed again) counts as a new session and zooms again.
  const session = React.useRef(false);
  /** The last camera command this follow ISSUED, and whether it was heading-up when it did.
   *
   *  Both guard against re-commanding a camera that is already going where it is told, which an easeTo
   *  does NOT do harmlessly: it cancels the animation in flight and starts another. The effect re-runs
   *  on every compass reading, and a phone in a hand produces those several times a second — each one
   *  restarting a 1000ms ease, which is the wobble. */
  const issued = React.useRef<{
    camera: string;
    headingUp: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!map || !fix || !following) {
      session.current = false;
      return;
    }
    // Hand over, but deliberately WITHOUT ending the session: when the vehicle is deselected we want to
    // resume panning at whatever zoom the pair fit settled on, not treat it as a new focus and zoom
    // back in on the dot — the user didn't ask to go anywhere.
    if (vehicleOwnsCamera) return;
    const focusing = !session.current;
    session.current = true;
    void sheetHeight; // dependency-only: re-centre when the sheet settles at a new snap
    // Nothing left to centre INTO — the sheet has all but covered the viewport (a landscape phone), so a
    // re-centre would shift the dot under the sheet rather than into view. A press of the button is the
    // exception: the user has explicitly asked to go there and can drag the sheet down to look.
    if (!focusing && !hasMapRoom()) return;

    // ROTATION ONLY — the pitch is not this follow's to set. Tilting belongs to CompassFab, which owns
    // it for the whole map, so a user who tilted before pressing locate stays tilted, and one who did
    // not is not tilted for them. This effect re-runs on every compass reading; commanding a pitch here
    // as well would have each of those fight whatever the tilt toggle had last asked for.
    //
    // Heading-up turns the map to face the device, but only once the compass has actually read
    // something: until then `bearing` is left alone rather than snapped, so arming it on a device with
    // no magnetometer simply leaves the rotation where it was.
    //
    // PUTTING IT AWAY FACES NORTH, ON THE TRANSITION ONLY. Still-rotated-but-not-following-the-compass is
    // a state the user has no control for — this is the only thing here that turns the map, so putting
    // it away has to put the rotation away too. But only as it goes: forcing north on every ordinary
    // follow pass would snap the map back each time a fix arrived, so a user who turned it by hand could
    // not keep it turned.
    const leavingHeadingUp = !headingUp && issued.current?.headingUp === true;
    const bearing = headingUp
      ? heading != null
        ? { bearing: heading }
        : {}
      : leavingHeadingUp
        ? { bearing: 0 }
        : {};

    // Same camera as last time → the animation already running is going there. Re-issuing would cancel
    // and restart it. `focusing` is exempt: an explicit press re-centres even from a standstill.
    const camera = JSON.stringify([fix.lon, fix.lat, bearing]);
    if (!focusing && issued.current?.camera === camera) return;
    issued.current = { camera, headingUp };

    map.easeTo({
      center: [fix.lon, fix.lat],
      ...(focusing ? { zoom: Math.max(map.getZoom(), focusZoom()) } : {}),
      // HEADING-UP. Folded into the follow rather than given a camera of its own: two easeTo callers on
      // the same map cancel each other mid-flight, which is the stutter useVehicleFollow was just taught
      // to avoid. No `pitch` key at all, so an easeTo that only re-centres leaves the tilt untouched.
      ...bearing,
      offset: getFitOffset(),
      // Per-fix pans run for exactly as long as the dot's glide, with the same curve, so the camera and
      // the dot move as one piece and the dot stays pinned to the focus point throughout — see
      // useVehicleFollow, which pairs with the vehicle markers the same way. The session's opening
      // zoom-in is a different gesture (a focus, not a follow), so it keeps its own duration.
      duration: focusing ? 700 : VEHICLES.animationMs,
      easing: easeInOutQuad,
    });
  }, [map, fix, following, sheetHeight, vehicleOwnsCamera, headingUp, heading]);

  // Moving the camera by hand drops the follow, so it never fights the user; the button re-arms it.
  // Our own easeTo above is not a user move, so following never cancels itself.
  useUserCameraMove(map, stopFollowing);

  return null;
}
