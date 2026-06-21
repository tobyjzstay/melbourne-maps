// @refresh reset
"use client";

import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Trip } from "@/types/trips";
import {
  VehiclePosition,
  VehiclePositions,
} from "@/types/vehiclepositions";
import { GoogleMap } from "@react-google-maps/api";
import React from "react";
import simplify from "simplify-js";
import { Filters } from "./filters";
import { Information } from "./information";
import { Navigation } from "./navigation";
import { TrackLayout } from "./tracklayout";
import {
  getRouteColors,
  getRouteMap,
  getShapeMap,
  getTripMap,
  getZIndex,
  ZIndexLayer,
} from "./util";
import { Vehicles } from "./vehicles";

const CENTER = { lat: -37.8136, lng: 144.9631 }; // Melbourne CBD
const ZOOM = 13;
const UPDATE_INTERVAL = 5000; // GTFS-R tram feed refreshes ~every 60s
const SIMPLIFY_TOLERANCE = 0.0001; // base simplify tolerance at ZOOM
const ZOOM_DEBOUNCE = 350;

export type Selected = {
  polylines: google.maps.Polyline[];
  trip: Trip | null;
  vehicleId?: string | null; // fleet number, set when a live tram is selected
};

/** "routes" = GTFS route lines; "tracks" = the full physical OSM network. */
export type View = "routes" | "tracks";

export const MapContext = React.createContext<{
  map: google.maps.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  view: View;
  setView: React.Dispatch<React.SetStateAction<View>>;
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

function Maps() {
  const [map, setMap] = React.useState<google.maps.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({
    polylines: [],
    trip: null,
  });
  const [view, setView] = React.useState<View>("routes");
  const [zoom, setZoom] = React.useState(ZOOM);
  const zoomRef = React.useRef(ZOOM);
  const zoomTimeoutRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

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

  const [routeMap, setRouteMap] = React.useState<Map<string, Route> | null>(
    null,
  );
  const [shapesMap, setShapesMap] = React.useState<Map<string, Shape[]> | null>(
    null,
  );
  const [tripMap, setTripMap] = React.useState<Map<string, Trip> | null>(null);

  React.useEffect(() => {
    Promise.all([getRouteMap(), getShapeMap(), getTripMap()]).then(
      ([routes, shapes, trips]) => {
        setRouteMap(routes);
        setShapesMap(shapes);
        setTripMap(trips);
      },
    );
  }, []);

  // Track hidden routes (empty = all visible) so initial state needs no effect.
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback(
    (id: string) => !hiddenIds.has(id),
    [hiddenIds],
  );

  // draw one polyline per unique shape, coloured by its route (once)
  const polylinesRef = React.useRef<Map<string, google.maps.Polyline[]>>(
    new Map(),
  );
  // full (unsimplified) path per drawn polyline, for re-simplifying on zoom
  const pathsRef = React.useRef<
    Map<google.maps.Polyline, google.maps.LatLngLiteral[]>
  >(new Map());
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !tripMap) return;
    if (polylinesRef.current.size > 0) return;

    // Trams have ~1700 shape_ids (mostly schedule-version duplicates of the
    // same line). Draw one representative — the longest — per route+direction.
    const chosen = new Map<
      string,
      { shape_id: string; trip: Trip; route: Route; points: number }
    >();
    tripMap.forEach((trip) => {
      const { route_id, shape_id, direction_id } = trip;
      if (!shape_id) return;
      const route = routeMap.get(route_id);
      const shapes = shapesMap.get(shape_id);
      if (!route || !shapes) return;
      const key = `${route_id}:${direction_id ?? 0}`;
      const existing = chosen.get(key);
      if (!existing || shapes.length > existing.points)
        chosen.set(key, { shape_id, trip, route, points: shapes.length });
    });

    let index = 0;
    chosen.forEach(({ shape_id, trip, route }) => {
      const { route_id } = route;
      const shapes = shapesMap.get(shape_id)!;

      const path = toPath(shapes);
      const simplified = simplifyPath(path, toleranceForZoom(zoomRef.current));
      const { polylineColor } = getRouteColors(route);
      const visible = getVisibility(route_id);
      const zIndex = getZIndex(index++, ZIndexLayer.POLYLINE);

      const bounds = new google.maps.LatLngBounds();
      path.forEach((point) => bounds.extend(point));

      const stroke = new google.maps.Polyline({
        map,
        path: simplified,
        strokeColor: "#ffffff",
        strokeWeight: 5,
        visible,
        zIndex: zIndex - 1,
      });
      const fill = new google.maps.Polyline({
        map,
        path: simplified,
        strokeColor: polylineColor,
        strokeWeight: 3,
        visible,
        zIndex,
      });

      const onClick = () => {
        const selectedZ = getZIndex(index, ZIndexLayer.POLYLINE_SELECTED);
        const highlight = new google.maps.Polyline({
          map,
          path,
          strokeColor: polylineColor,
          strokeWeight: 6,
          zIndex: selectedZ,
        });
        setSelected((prev) => {
          prev.polylines.forEach((polyline) => polyline.setMap(null));
          return { polylines: [highlight], trip };
        });
        map.fitBounds(bounds);
      };
      [fill, stroke].forEach((polyline) =>
        polyline.addListener("click", onClick),
      );

      pathsRef.current.set(fill, path);
      pathsRef.current.set(stroke, path);
      const list = polylinesRef.current.get(route_id) ?? [];
      list.push(fill, stroke);
      polylinesRef.current.set(route_id, list);
    });
  }, [map, routeMap, shapesMap, tripMap, getVisibility]);

  // re-simplify route lines whenever the (debounced) zoom level changes
  React.useEffect(() => {
    if (!map) return;
    const tolerance = toleranceForZoom(zoom);
    pathsRef.current.forEach((fullPath, polyline) => {
      polyline.setPath(simplifyPath(fullPath, tolerance));
    });
  }, [map, zoom]);

  // sync polyline visibility with the route filter
  React.useEffect(() => {
    polylinesRef.current.forEach((polylines, routeId) => {
      const visible = view === "routes" && !hiddenIds.has(routeId);
      polylines.forEach((polyline) => polyline.setVisible(visible));
    });
  }, [hiddenIds, view]);

  // poll realtime vehicle positions
  const [vehicleMap, setVehicleMap] = React.useState<
    Map<string, VehiclePosition>
  >(new Map());
  const markersMapRef = React.useRef(
    new Map<string, google.maps.marker.AdvancedMarkerElement[]>(),
  );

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
          hiddenIds,
          getVisibility,
          setHiddenIds,
          selected,
          setSelected,
          view,
          setView,
        }}
      >
        {view === "routes" && <Filters />}
        <TrackLayout />
        <Navigation />
        <Information />
        <MarkersMapContext.Provider value={markersMapRef}>
          <GoogleMap
            onLoad={onMapLoad}
            mapContainerStyle={{ width: "100%", height: "100%" }}
          >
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
