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

// A sphere's, within a fraction of a percent of the ellipsoid's at this scale. Same as the station
// hulls use.
const METRES_PER_DEGREE = 111_320;


const EMPTY = {
  type: "FeatureCollection",
  features: [],
} as Parameters<maplibregl.GeoJSONSource["setData"]>[0];

// Rebuilt per animation frame (see the glide below), so the halo's radius tweens with the dot's
// position instead of stepping to the new accuracy mid-glide. 64 points is cheap.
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

// The accuracy halo as a polygon on the ground: it means a distance in metres, and a pixel
// circle-radius is right at one zoom (and, faked with a zoom expression, one latitude) only.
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

/** The "you are here" dot, its accuracy halo, and the camera that follows them. Draws nothing until
 *  armed (the mobile FAB, see LocateFab).
 *
 *  Canvas layers, not a DOM marker: only the map can size a geographic halo, and canvas doesn't reflow
 *  on pan. So the dot sits under the vehicle markers, which is the right way round. */
export function UserLocation() {
  const { map } = React.useContext(MapContext);
  const { fix, following, headingUp } = useLocation();
  const { heading } = useDeviceHeading();
  // A selected, followed vehicle frames the pair of us (see useVehicleFollow), so this stands down;
  // with both armed the map flicked between them every second.
  const { autoFocus, selected } = React.useContext(SelectedContext);
  const vehicleOwnsCamera = autoFocus && !!selected?.vehicle;
  // Re-centre when the sheet settles at a new snap height (dragging it to peek opens map to the south).
  // getFitOffset reads it.
  const sheetHeight = useSheetHeight();

  // Keyed on the map alone, so a position update sets data (below) instead of rebuilding the layers
  // every second.
  React.useEffect(() => {
    if (!map || map.getSource(SOURCE)) return;
    map.addSource(SOURCE, { type: "geojson", data: EMPTY });
    // Appended on top of everything (no layer exists at the MARKER tier).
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
      // map.remove() drops the style, and getLayer/getSource then throw. In dev, editing maps.tsx removes
      // the old map while this cleanup is pending, and the throw forced a full reload. getStyle() returns
      // undefined instead of throwing.
      if (!map.getStyle()) return;
      for (const layer of [DOT, HALO])
        if (map.getLayer(layer)) map.removeLayer(layer);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  // Where the dot is drawn, trailing the newest fix during the glide. A ref: it changes 60 times a
  // second and nothing renders from it.
  const drawn = React.useRef<LocationFix | null>(null);

  // Glide to each new fix with the vehicle markers' duration and curve (VEHICLES.animationMs,
  // easeInOutQuad). The follow camera below uses the same numbers, or it arrives first and the dot
  // drifts into the centre after it.
  React.useEffect(() => {
    const source = map?.getSource(SOURCE) as maplibregl.GeoJSONSource | null;
    if (!source) return;
    if (!fix) {
      // Disarmed: drop the trail so re-arming doesn't glide across town from the old position.
      drawn.current = null;
      source.setData(EMPTY);
      return;
    }
    const from = drawn.current;
    if (!from) {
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
    // A fix arriving mid-glide cancels this one and starts from `drawn`; at 1Hz with a 1s glide they
    // overlap constantly.
    return () => cancelAnimationFrame(frame);
  }, [map, fix]);

  // The session's first move is a focus (zoom in, like selecting a vehicle); later fixes only pan.
  // Re-arming after a pan starts a new session.
  const session = React.useRef(false);
  /** The last camera command issued. An easeTo to where the camera is already going isn't harmless: it
   *  cancels the animation and restarts it, and this effect re-runs on every compass reading, several
   *  times a second (the wobble). */
  const issued = React.useRef<{
    camera: string;
    headingUp: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!map || !fix || !following) {
      session.current = false;
      return;
    }
    // Without ending the session: after deselecting the vehicle, resume panning at the pair-fit zoom
    // rather than zooming back in on the dot.
    if (vehicleOwnsCamera) return;
    const focusing = !session.current;
    session.current = true;
    void sheetHeight; // dependency-only: re-centre when the sheet settles at a new snap
    // The sheet has all but covered the viewport (landscape phone), so a re-centre would put the dot
    // under it. An explicit press is exempt.
    if (!focusing && !hasMapRoom()) return;

    // Rotation only: pitch belongs to CompassFab, and commanding it on every compass reading would fight
    // the tilt toggle. Heading-up waits for a compass reading, so a device with no magnetometer keeps its
    // rotation.
    //
    // Leaving heading-up faces north, on the transition only: nothing else here turns the map back, but
    // forcing north on every follow pass would undo a user's own rotation each fix.
    const leavingHeadingUp = !headingUp && issued.current?.headingUp === true;
    const bearing = headingUp
      ? heading != null
        ? { bearing: heading }
        : {}
      : leavingHeadingUp
        ? { bearing: 0 }
        : {};

    // Same camera as last time: the running animation is already going there. An explicit press
    // (`focusing`) re-centres anyway.
    const camera = JSON.stringify([fix.lon, fix.lat, bearing]);
    if (!focusing && issued.current?.camera === camera) return;
    issued.current = { camera, headingUp };

    map.easeTo({
      center: [fix.lon, fix.lat],
      ...(focusing ? { zoom: Math.max(map.getZoom(), focusZoom()) } : {}),
      // Folded into the follow rather than a separate camera: two easeTo callers cancel each other
      // mid-flight. No `pitch` key, so the tilt is untouched.
      ...bearing,
      offset: getFitOffset(),
      // Same duration and curve as the dot's glide, so the dot stays pinned to the focus point (as
      // useVehicleFollow does with vehicle markers). The opening focus keeps its own duration.
      duration: focusing ? 700 : VEHICLES.animationMs,
      easing: easeInOutQuad,
    });
  }, [map, fix, following, sheetHeight, vehicleOwnsCamera, headingUp, heading]);

  // A manual camera move drops the follow; the button re-arms it. Our own easeTo isn't a user move.
  useUserCameraMove(map, stopFollowing);

  return null;
}
