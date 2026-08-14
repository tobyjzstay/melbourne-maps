// @refresh reset
"use client";

import { StopDeparture } from "@/types/departures";
import { Route, Shape, Stop, Trip } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP } from "./constants";
import { Filters } from "./filters";
import { Information } from "./information";
import { StationInformation } from "./information/StationInformation";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { setupMapLayers } from "./lib/map-setup";
import { buildRoutesGeoJSON } from "./lib/route-geojson";
import { computeMainShapeIds } from "./lib/variants";
import { Navigation } from "./navigation";
import { RailLayer } from "./rail-layer";
import { RailStations } from "./rail-stations";
import { Stops } from "./stops";
import { TramLayer } from "./tram-layer";
import { useLayerVisibility } from "./useLayerVisibility";
import { useMapData } from "./useMapData";
import { MapSettingsContext, useMapSettings } from "./useMapSettings";
import { useRouteLabels } from "./useRouteLabels";
import { useSelection } from "./useSelection";
import { useVehiclePolling } from "./useVehiclePolling";
import { PatternSchedule, ShapeMeta } from "./util";
import { Vehicles } from "./vehicles";
const CENTER = MAP.center;
const ZOOM: number = MAP.zoom.default;

export type Selected = {
  stop?: Stop;
  trip?: Trip;
  vehicle?: transit_realtime.IVehiclePosition;
  // A TramTracker departure-board row whose tram isn't on the map (no live vehicle,
  // no GTFS trip). Selecting it shows what TramTracker gives us — route, destination,
  // and fleet info from the physical tram number — instead of doing nothing.
  departure?: StopDeparture;
  // A rail station (all platforms of one parent_station) selected by clicking the shaded
  // station hull — shows a merged departures board across every platform. See app/stations.tsx.
  station?: { id: string; name: string; stopIds: string[]; stops: Stop[] };
};

export const SelectedContext = React.createContext<{
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
}>(Object.create(null));

export const MapContext = React.createContext<{
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  tripShapeMap: Map<string, string> | null;
  stopMap: Map<string, Stop> | null;
  // pattern id → weekly first-stop departure minutes; drives the filter's time-aware status dot.
  patternSchedule: PatternSchedule | null;
  hiddenIds: Set<string>;
  getVisibility: (id: string) => boolean;
  setHiddenIds: React.Dispatch<React.SetStateAction<Set<string>>>;
  // Current map zoom (updated when a zoom settles) — lets the panel disable toggles for layers that
  // aren't visible at this zoom (e.g. labels below MAP.zoom.label, arrows below MAP.zoom.arrow).
  zoom: number;
  // shape_ids that count as their route's main (busiest pattern per direction + overrides) — the
  // single source of truth for the icon suffix, shared by the filter and every single-shape icon.
  mainShapeIds: Set<string>;
  // Feeds with ≥1 visible route (derived from hiddenIds) — gates stop/vehicle
  // visibility by mode.
  activeFeeds: Set<string>;
}>(Object.create(null));

// Live vehicle positions (id → position, values carry trip.tripId), refreshed every poll. Kept in its
// OWN context, separate from MapContext: vehicleMap gets a new reference on every poll, so bundling it
// with the (otherwise stable) map data would re-render every MapContext consumer — layers, panels,
// filters — a few times a second, even the ones that never read a vehicle. Only the departures-board
// rows consume this directly; the info panel gets its one selected vehicle as a prop (see Maps) so it
// can stay memoised and only re-render as that vehicle moves.
export const VehicleContext = React.createContext<
  Map<string, transit_realtime.IVehiclePosition>
>(new Map());

// shape_ids with a live vehicle on them right now (pruned each poll — see useVehiclePolling). Its own
// context, not MapContext: unlike the rest of the map data it changes as vehicles come and go, so only
// the filter (whose status dots depend on it) should re-render when it does — not every map layer.
export const LiveShapesContext = React.createContext<Set<string>>(new Set());

export const MarkersMapContext = React.createContext<React.RefObject<
  Map<string, maplibregl.Marker[]>
> | null>(null);

function Maps() {
  const mapContainer = React.useRef<HTMLDivElement>(null);
  const [map, setMap] = React.useState<maplibregl.Map | null>(null);
  const [selected, setSelected] = React.useState<Selected>({});
  // Display toggles (their own context — see useMapSettings). Pull the few this component itself
  // needs for the hooks below; the rest reach consumers via MapSettingsContext.
  const settings = useMapSettings();
  const { debugMode, networkModes, nightMode, showArrows, showRouteLabels } =
    settings;
  // Current map zoom, tracked so the filter panel can disable toggles for layers hidden at this zoom.
  const [zoom, setZoom] = React.useState(ZOOM);

  // Initialise MapLibre once the container div is mounted.
  React.useEffect(() => {
    if (!mapContainer.current) return;
    const m = new maplibregl.Map({
      container: mapContainer.current,
      // Our own baked PTV base style (scripts/build-map-style.ts) — the map renders the PTV palette on
      // the first frame instead of flashing Liberty's defaults and restyling on load. Tiles still come
      // from openfreemap (the baked style keeps Liberty's sources); only the look is ours.
      style: "/map-style.json",
      center: [CENTER.lng, CENTER.lat],
      zoom: ZOOM,
    });
    m.on("error", (e) => console.error("[maplibre]", e.error));
    m.on("load", () => {
      setupMapLayers(m);
      setMap(m);
    });
    return () => {
      m.remove();
    };
  }, []);

  // Change cursor to pointer when hovering over a route.
  React.useEffect(() => {
    if (!map) return;
    const enter = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const leave = () => {
      map.getCanvas().style.cursor = "";
    };
    map.on("mouseenter", LAYERS.routes.line, enter);
    map.on("mouseleave", LAYERS.routes.line, leave);
    return () => {
      map.off("mouseenter", LAYERS.routes.line, enter);
      map.off("mouseleave", LAYERS.routes.line, leave);
    };
  }, [map]);

  const {
    routeMap,
    shapesMap,
    shapeMetaMap,
    tripShapeMap,
    setTripShapeMap,
    stopMap,
    patternSchedule,
  } = useMapData();
  // Synthetic future-rail stations (SRL, Melbourne Airport Rail) merged into
  // stopMap below, plus the stop_ids each future-line phase serves in order (for
  // highlighting when one of its variants is selected).
  const [liveShapeIds, setLiveShapeIds] = React.useState<Set<string>>(
    new Set(),
  );

  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(new Set());
  const getVisibility = React.useCallback(
    (id: string) => !hiddenIds.has(id),
    [hiddenIds],
  );

  // Feeds with at least one visible route — a mode is "on" iff a route of it shows.
  // Derived from hiddenIds (the single source of truth for selection), it drives
  // stop/vehicle visibility by mode so hiding a whole mode hides its stops too.
  // Route_ids that actually appear in the filter (they have a shape). Shapeless
  // routes can't be unchecked, so they must not keep a feed permanently "active" —
  // otherwise unchecking every zone never empties activeFeeds and the fast paths
  // (idle vehicle poll, no stops) never trigger.
  const shapedRouteIds = React.useMemo(() => {
    const s = new Set<string>();
    if (shapeMetaMap)
      for (const m of shapeMetaMap.values()) if (m.route_id) s.add(m.route_id);
    return s;
  }, [shapeMetaMap]);

  const activeFeeds = React.useMemo(() => {
    const feeds = new Set<string>();
    if (routeMap) {
      for (const route of routeMap.values()) {
        if (!shapedRouteIds.has(route.route_id)) continue; // only toggleable routes gate visibility
        if (!hiddenIds.has(route.route_id))
          feeds.add(route.feed ?? String(route.route_type));
      }
    }
    return feeds;
  }, [routeMap, hiddenIds, shapedRouteIds]);

  // The route icon's "main" set — busiest pattern per (route, direction) + overrides. Shared by the
  // filter and every single-shape icon so their suffixes always agree.
  const mainShapeIds = React.useMemo(
    () => computeMainShapeIds(shapeMetaMap ?? new Map()),
    [shapeMetaMap],
  );

  // Combined route-code labels along shared corridors (owns the routeLabels source + chip images).
  useRouteLabels({
    map,
    routeMap,
    shapesMap,
    shapeMetaMap,
    hiddenIds,
    nightMode,
    networkModes,
    showRouteLabels,
  });

  // Populate (or refresh) the routes GeoJSON source on data change.
  React.useEffect(() => {
    if (!map || !routeMap || !shapesMap || !shapeMetaMap) return;
    const source = map.getSource(SOURCES.routes) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const routes = buildRoutesGeoJSON(routeMap, shapesMap, shapeMetaMap);
    source.setData(routes as Parameters<typeof source.setData>[0]);
  }, [map, routeMap, shapesMap, shapeMetaMap]);

  // Route-line layer styling (filter + colour + arrow visibility) from the display toggles.
  useLayerVisibility({
    map,
    hiddenIds,
    networkModes,
    nightMode,
    mainShapeIds,
    showArrows,
  });

  // Track the map zoom (on settle) so the panel can disable toggles for layers hidden at this zoom.
  React.useEffect(() => {
    if (!map) return;
    const onZoom = () => setZoom(map.getZoom());
    onZoom();
    map.on("zoomend", onZoom);
    return () => void map.off("zoomend", onZoom);
  }, [map]);

  // Selection: highlighted route, on-demand shape loading, fit-to-selection, and click handlers.
  const { vehicleShapesMap } = useSelection({
    map,
    selected,
    setSelected,
    routeMap,
    shapesMap,
    shapeMetaMap,
    tripShapeMap,
    setTripShapeMap,
    liveShapeIds,
    debugMode,
    mainShapeIds,
  });

  // Live vehicle positions (id → position) + their markers, polled on an interval.
  const { vehicleMap, markersMapRef } = useVehiclePolling({
    routeMap,
    shapesMap,
    activeFeeds,
    tripShapeMap,
    setTripShapeMap,
    setLiveShapeIds,
  });

  const selectedContextValue = React.useMemo(
    () => ({ selected, setSelected }),
    // setSelected is a stable React dispatcher; selected is the only real dep.

    [selected],
  );

  const mapContextValue = React.useMemo(
    () => ({
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      patternSchedule,
      hiddenIds,
      getVisibility,
      setHiddenIds,
      zoom,
      mainShapeIds,
      activeFeeds,
    }),
    // setHiddenIds is a stable dispatcher — omitted from deps.
    [
      map,
      routeMap,
      shapesMap,
      shapeMetaMap,
      tripShapeMap,
      stopMap,
      patternSchedule,
      hiddenIds,
      getVisibility,
      zoom,
      mainShapeIds,
      activeFeeds,
    ],
  );

  // Vehicle markers follow the selection, mirroring the stops/ticks. Isolate a single vehicle whenever
  // we know its id — a pinned live vehicle, OR the vehicle id a clicked departure carries (so an
  // upcoming departure shows just that one vehicle, wherever it is, not every vehicle on the route).
  // Keyed the same way as vehicleMap (vehicle id, else trip id); null → browse view.
  const selectedVehicleId =
    selected.vehicle?.vehicle?.id ??
    selected.vehicle?.trip?.tripId ??
    selected.departure?.vehicleRef ??
    (selected.departure?.vehicleNo != null
      ? String(selected.departure.vehicleNo)
      : null) ??
    // A specific service (a clicked departure) with no live vehicle: isolate to its trip id — which
    // matches no marker — so we render ONLY its vehicle (none here), never every vehicle on the
    // variant. A bare route/variant selection has no departure, so this stays null and selectedShapeId
    // (below) shows all the variant's vehicles instead.
    (selected.departure
      ? (selected.departure.tripId ?? selected.trip?.trip_id ?? null)
      : null);
  // A route/variant picked with no vehicle id (map line / filter panel) shows only the vehicles running
  // that exact variant — not every vehicle on the route. Vehicles.tsx matches by the shape's *pattern*
  // (a variant), because PTV reissues one pattern's geometry under several shape_ids per service period,
  // so a running vehicle usually reports a different shape_id from the variant's representative.
  const selectedShapeId =
    !selectedVehicleId && selected.trip
      ? (selected.trip.shape_id ?? null)
      : null;

  return (
    <div className="relative h-screen w-screen overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <MapSettingsContext.Provider value={settings}>
            {/* Only the filter's status dots depend on which shapes are live; isolate that per-poll
                churn here so it doesn't re-render the map layers. */}
            <LiveShapesContext.Provider value={liveShapeIds}>
              <Filters />
            </LiveShapesContext.Provider>
            <RailLayer />
            <TramLayer />
            <Navigation />
            {/* These panels' live bits (departures rows, last-updated chip, focus-to-vehicle button)
                read vehicles per poll from here; the panels themselves stay memoised. */}
            <VehicleContext.Provider value={vehicleMap}>
              <Information selected={selected} />
              {selected.station && (
                <StationInformation station={selected.station} />
              )}
            </VehicleContext.Provider>
            <Stops />
            <RailStations />
            <MarkersMapContext.Provider value={markersMapRef}>
              <div ref={mapContainer} className="absolute inset-0 z-0 h-full" />
              <Vehicles
                map={map}
                routeMap={routeMap}
                shapesMap={vehicleShapesMap}
                tripShapeMap={tripShapeMap}
                shapeMetaMap={shapeMetaMap}
                vehicleMap={vehicleMap}
                getVisibility={getVisibility}
                selectedVehicleId={selectedVehicleId}
                selectedShapeId={selectedShapeId}
                setSelected={setSelected}
              />
            </MarkersMapContext.Provider>
          </MapSettingsContext.Provider>
        </MapContext.Provider>
      </SelectedContext.Provider>
    </div>
  );
}

export default Maps;
