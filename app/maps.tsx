// @refresh reset
"use client";

import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { VehiclePosition, VehiclePositions } from "@/types/vehiclepositions";
import { GoogleMap } from "@react-google-maps/api";
import React from "react";
import simplify from "simplify-js";
import { MAP, STROKE, VEHICLES } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { Navigation } from "./navigation";
import { TrackLayout } from "./tracklayout";
import { getRouteColors, getRouteMap, getShapeMap, getStopMap, getTripMap, getZIndex, ZIndexLayer } from "./util";
import { Vehicles } from "./vehicles";

const CENTER = MAP.center;
const ZOOM: number = MAP.zoom;
const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;
const SIMPLIFY_TOLERANCE = MAP.simplifyTolerance;
const ZOOM_DEBOUNCE = MAP.zoomDebounceMs;

// Debug: shift each route by routeIndex * this many degrees north so deduped
// segment gaps are visible as breaks in the staggered lines. Set to 0 to disable.
const DEBUG_SEG_OFFSET = 0;

export type Selected = {
  polylines: google.maps.Polyline[];
  trip: Trip | null;
  vehicleId?: string | null; // fleet number, set when a live tram is selected
};

export const MapContext = React.createContext<{
  map: google.maps.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  stopMap: Map<string, Stop> | null;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  showTracks: boolean; // OSM track-network overlay, drawn beneath the routes
  setShowTracks: React.Dispatch<React.SetStateAction<boolean>>;
}>(Object.create(null));

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, google.maps.marker.AdvancedMarkerElement[]>
> | null>(null);

function toPath(shapes: Shape[]) {
  return shapes
    .slice()
    .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
    .map((shape) => ({ lat: shape.shape_pt_lat, lng: shape.shape_pt_lon }));
}

// Simplify harder when zoomed out and finer when zoomed in, so route lines stay
// smooth at every zoom level instead of being frozen at the initial detail.
function toleranceForZoom(zoom: number) {
  return SIMPLIFY_TOLERANCE * Math.pow(2, ZOOM - zoom);
}

function simplifyPath(path: google.maps.LatLngLiteral[], tolerance: number) {
  const points = simplify(
    path.map((point) => ({ x: point.lng, y: point.lat })),
    tolerance,
    true,
  );
  return points.map((point) => ({ lat: point.y, lng: point.x }));
}

// Snap to ~5 m grid so floating-point noise doesn't prevent matching
// segments that are geographically identical across different shapes.
const SEG_SNAP = 0.00005;
const snapV = (v: number) => Math.round(v / SEG_SNAP) * SEG_SNAP;

function segmentKey(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const p1 = `${snapV(a.lat)},${snapV(a.lng)}`;
  const p2 = `${snapV(b.lat)},${snapV(b.lng)}`;
  return p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`;
}

// Split path into runs of consecutive unseen segments, marking each as seen.
function novelRuns(path: { lat: number; lng: number }[], seen: Set<string>): { lat: number; lng: number }[][] {
  const runs: { lat: number; lng: number }[][] = [];

  let runStart = -1;

  for (let i = 0; i < path.length - 1; i++) {
    const key = segmentKey(path[i], path[i + 1]);
    if (!seen.has(key)) {
      if (runStart === -1) runStart = i;
      seen.add(key);
    } else if (runStart !== -1) {
      const start = Math.max(0, runStart - 1); // leading padding point
      const end = Math.min(path.length - 1, i + 1); // trailing padding point
      runs.push(path.slice(start, end + 1));
      runStart = -1;
    }
  }
  if (runStart !== -1) {
    const start = Math.max(0, runStart - 1);
    runs.push(path.slice(start));
  }

  return runs;
}

function Maps() {
  const [map, setMap] = React.useState<google.maps.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({
    polylines: [],
    trip: null,
  });
  const [showTracks, setShowTracks] = React.useState(true);
  const [zoom, setZoom] = React.useState(ZOOM);
  const zoomRef = React.useRef(ZOOM);
  const zoomTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const onMapLoad = (map: google.maps.Map) => {
    map.setOptions({
      center: CENTER,
      clickableIcons: false,
      disableDefaultUI: true,
      mapId: process.env.NEXT_PUBLIC_GOOGLE_MAPS_ID,
      mapTypeId: google.maps.MapTypeId.ROADMAP,
      scaleControl: true,
      zoom: ZOOM,
      zoomControl: true,
    });
    setMap(map);
  };

  React.useEffect(() => {
    if (!map) return;
    const listener = map.addListener("click", () =>
      setSelected((prev) => {
        prev.polylines.forEach((polyline) => polyline.setMap(null));
        return { polylines: [], trip: null };
      }),
    );
    return () => listener.remove();
  }, [map]);

  // Track zoom (debounced) so route lines can be re-simplified at the new level.
  React.useEffect(() => {
    if (!map) return;
    const listener = map.addListener("zoom_changed", () => {
      if (zoomTimeoutRef.current) clearTimeout(zoomTimeoutRef.current);
      zoomTimeoutRef.current = setTimeout(() => {
        const z = map.getZoom();
        if (z != null) {
          zoomRef.current = z;
          setZoom(z);
        }
      }, ZOOM_DEBOUNCE);
    });
    return () => {
      listener.remove();
      if (zoomTimeoutRef.current) clearTimeout(zoomTimeoutRef.current);
    };
  }, [map]);

  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(null);
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(null);
  const [tripMap, setTripMap] = React.useState<Map<string, Trip> | null>(null);
  const [stopMap, setStopMap] = React.useState<Map<string, Stop> | null>(null);

  React.useEffect(() => {
    Promise.all([getRouteMap(), getShapeMap(), getTripMap(), getStopMap()]).then(([routes, shapes, trips, stops]) => {
      setRouteMap(routes);
      setShapesMap(shapes);
      setTripMap(trips);
      setStopMap(stops);
    });
  }, []);

  // Track hidden routes (empty = all visible) so initial state needs no effect.
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback((id: string) => !hiddenIds.has(id), [hiddenIds]);

  const polylinesRef = React.useRef<Map<string, google.maps.Polyline[]>>(new Map());
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !tripMap) return;
    if (polylinesRef.current.size > 0) return;

    // Many trips share the same (route_id, shape_id). Keep one representative
    // per pair — novelRuns skips duplicate segments anyway, but iterating
    // 380k trips when only ~5k unique route+shape combinations exist is wasteful.
    const seenPairs = new Set<string>();
    const uniqueTrips: Trip[] = [];
    tripMap.forEach((trip) => {
      if (!trip.shape_id) return;
      const key = `${trip.route_id}\0${trip.shape_id}`;
      if (!seenPairs.has(key)) { seenPairs.add(key); uniqueTrips.push(trip); }
    });

    const drawnByRoute = new Map<string, Set<string>>();
    const pathByShape = new Map<string, google.maps.LatLngLiteral[]>();
    let index = 0;
    for (const trip of uniqueTrips) {
      const { route_id, shape_id } = trip;
      if (!shape_id) continue;
      const route = routeMap.get(route_id);
      if (!route || !shapesMap.has(shape_id)) continue;
      let path = pathByShape.get(shape_id);
      if (!path) {
        path = toPath(shapesMap.get(shape_id)!);
        pathByShape.set(shape_id, path);
      }
      const { polylineColor } = getRouteColors(route);
      const visible = getVisibility(route_id);
      const routeIndex = index++;
      const zIndex = getZIndex(routeIndex, ZIndexLayer.POLYLINE);
      const latShift = DEBUG_SEG_OFFSET * routeIndex;

      const bounds = new google.maps.LatLngBounds();
      path.forEach((point) => bounds.extend(point));

      // onClick highlights the full route path regardless of which run was clicked.
      const onClick = () => {
        const selectedZ = getZIndex(index, ZIndexLayer.POLYLINE_SELECTED);
        const highlight = new google.maps.Polyline({
          map,
          path,
          strokeColor: polylineColor,
          strokeWeight: STROKE.selected,
          zIndex: selectedZ,
        });
        setSelected((prev) => {
          prev.polylines.forEach((p) => p.setMap(null));
          return { polylines: [highlight], trip };
        });
        map.fitBounds(bounds);
      };

      // Skip segments this same route already drew (e.g. a shape that doubles
      // back on itself), but let different routes each draw their full path.
      let routeSegs = drawnByRoute.get(route_id);
      if (!routeSegs) drawnByRoute.set(route_id, routeSegs = new Set<string>());
      const runs = novelRuns(path, routeSegs);
      const list = polylinesRef.current.get(route_id) ?? [];
      for (const run of runs) {
        const shiftedRun = latShift
          ? run.map(({ lat, lng }) => ({ lat: lat + latShift, lng }))
          : run;
        const polyline = new google.maps.Polyline({
          map,
          path: shiftedRun,
          strokeColor: polylineColor,
          strokeWeight: STROKE.route,
          zIndex,
          visible,
        });
        polyline.addListener("click", onClick);
        list.push(polyline);

        if (DEBUG_SEG_OFFSET) {
          for (const pt of shiftedRun) {
            new google.maps.Circle({
              map,
              center: pt,
              radius: 15,
              strokeWeight: 0,
              fillColor: polylineColor,
              fillOpacity: 0.8,
              zIndex: zIndex + 1,
              clickable: false,
            });
          }
        }
      }
      polylinesRef.current.set(route_id, list);
    }
  }, [map, routeMap, shapesMap, tripMap, getVisibility]);

  // sync polyline visibility with the route filter
  React.useEffect(() => {
    polylinesRef.current.forEach((polylines, routeId) => {
      const visible = !hiddenIds.has(routeId);
      polylines.forEach((polyline) => polyline.setVisible(visible));
    });
  }, [hiddenIds]);

  // poll realtime vehicle positions
  const [vehicleMap, setVehicleMap] = React.useState<Map<string, VehiclePosition>>(new Map());
  const markersMapRef = React.useRef(new Map<string, google.maps.marker.AdvancedMarkerElement[]>());

  React.useEffect(() => {
    if (!routeMap || !shapesMap || !tripMap) return;

    const update = async () => {
      try {
        const response = await fetch("/api/vehiclepositions");
        const feed: VehiclePositions = await response.json();
        setVehicleMap((prev) => {
          const next = new Map(prev);
          const seen = new Set<string>();
          feed.entity?.forEach(({ vehicle }) => {
            const id = vehicle.vehicle?.id ?? vehicle.trip?.trip_id;
            if (!id) return;
            next.set(id, vehicle);
            seen.add(id);
          });
          prev.forEach((_, id) => {
            if (seen.has(id)) return;
            next.delete(id);
            markersMapRef.current.get(id)?.forEach((marker) => {
              marker.map = null;
            });
            markersMapRef.current.delete(id);
          });
          return next;
        });
      } catch {
        // transient fetch/parse errors are ignored; next poll retries
      }
    };

    update();
    const interval = setInterval(update, UPDATE_INTERVAL);
    return () => clearInterval(interval);
  }, [routeMap, shapesMap, tripMap]);

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <MapContext.Provider
        value={{
          map,
          routeMap,
          shapesMap,
          tripMap,
          stopMap,
          hiddenIds,
          getVisibility,
          setHiddenIds,
          selected,
          setSelected,
          showTracks,
          setShowTracks,
        }}
      >
        <Filters />
        <TrackLayout />
        <Navigation />
        <Information />
        <MarkersMapContext.Provider value={markersMapRef}>
          <GoogleMap onLoad={onMapLoad} mapContainerStyle={{ width: "100%", height: "100%" }}>
            <Vehicles
              map={map}
              routeMap={routeMap}
              shapesMap={shapesMap}
              tripMap={tripMap}
              vehicleMap={vehicleMap}
              getVisibility={getVisibility}
              setSelected={setSelected}
            />
          </GoogleMap>
        </MarkersMapContext.Provider>
      </MapContext.Provider>
    </div>
  );
}

export default Maps;
