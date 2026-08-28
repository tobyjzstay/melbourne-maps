// @refresh reset
"use client";

import { StopDeparture } from "@/types/departures";
import { Route, RouteType, Shape, Stop, Trip } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP } from "./constants";
import { defaultHiddenRouteIds } from "./filters/groups";
import { departuresRunToday } from "./filters/status";
import { ResponsivePanels } from "./ResponsivePanels";
import { loadHiddenRoutes, saveHiddenRoutes } from "./lib/filterPersist";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { setupMapLayers } from "./lib/map-setup";
import { buildRoutesGeoJSON } from "./lib/route-geojson";
import { computeMainShapeIds } from "./lib/variants";
import { RailTrack } from "./rail-track";
import { RailStations } from "./rail-stations";
import { Stops } from "./stops";
import { TramTrack } from "./tram-track";
import { DisruptionsContext, useDisruptions } from "./useDisruptions";
import { useLayerVisibility } from "./useLayerVisibility";
import { useMapData } from "./useMapData";
import { useVehicleFollow } from "./useVehicleFollow";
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
  // A fleet number searched but not live right now — a "dummy" vehicle. The panel shows its class/image
  // (via getFleet) and, for trams, locates the physical tram through TramTracker. See FleetInformation.
  fleet?: { vehicleId: string; routeType: RouteType };
};

export const SelectedContext = React.createContext<{
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  // Follow mode: while true, the map keeps re-centring on a selected (moving) vehicle and the
  // timeline / services list keeps re-scrolling to the current stop / next service. Turned off by a
  // user pan (vehicle) or a user scroll of the list; re-armed by the Focus button. See useVehicleFollow.
  autoFocus: boolean;
  setAutoFocus: React.Dispatch<React.SetStateAction<boolean>>;
  // Bumped by the Focus button (and each new selection) — a one-shot "re-focus now" signal the lists
  // watch to re-scroll even when autoFocus itself didn't change (e.g. a static stop/route re-focus).
  focusNonce: number;
  refocus: () => void;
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
  // Follow mode (see SelectedContext). A new selection re-arms it (render-time, no extra pass); the
  // Focus button and each new selection also bump focusNonce to re-scroll the lists.
  const [autoFocus, setAutoFocus] = React.useState(true);
  const [focusNonce, setFocusNonce] = React.useState(0);
  const refocus = React.useCallback(() => setFocusNonce((n) => n + 1), []);
  const [prevSelected, setPrevSelected] = React.useState(selected);
  if (selected !== prevSelected) {
    setPrevSelected(selected);
    // A trip-sync (same physical vehicle continuing into a new run — see the effect below) replaces
    // `selected` but isn't a fresh user selection, so it must NOT re-arm a follow the user turned off,
    // nor snap the map back. Re-arm only when the target actually changes. (The timeline still
    // re-scrolls to the new run via its focusKey = tripId.)
    const sameVehicle =
      selected.vehicle?.vehicle?.id != null &&
      selected.vehicle.vehicle.id === prevSelected.vehicle?.vehicle?.id;
    if (!sameVehicle) {
      setAutoFocus(true);
      setFocusNonce((n) => n + 1);
    }
  }
  // Display toggles (their own context — see useMapSettings). Pull the few this component itself
  // needs for the hooks below; the rest reach consumers via MapSettingsContext.
  const settings = useMapSettings();
  const {
    debugMode,
    networkModes,
    nightMode,
    activeToday,
    showArrows,
    showRouteLabels,
  } = settings;
  // Current map zoom, tracked so the filter panel can disable toggles for layers hidden at this zoom.
  const [zoom, setZoom] = React.useState(ZOOM);
  // Active disruptions (service alerts), indexed by route_id / stop_id — polled once here, shared via
  // context to the filter and info panels.
  const disruptions = useDisruptions();
  // Wall-clock, ticked slowly, so the "active today" map filter re-evaluates across midnight (it keys off
  // the weekday, not the minute — a minute cadence is plenty; live-vehicle churn refreshes it sooner).
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);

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

  // Persisted alongside the display settings (see filterPersist). Lazy-init from storage (client-only, so
  // no hydration concern). A stored id for a route that no longer exists is harmless — it simply matches
  // nothing — so no validation against the current routeMap is needed on load.
  const [storedHidden] = React.useState(loadHiddenRoutes);
  const [hiddenIds, setHiddenIds] = React.useState<Set<string>>(
    () => new Set(storedHidden ?? undefined),
  );
  // First-time visitors (no saved selection) get the default view once the routes load: show only trams,
  // metro trains and regional trains, with rail-replacement buses hidden. A user who has ever changed the
  // filters has a stored selection, so we never override it. Ref, not state — it only gates a one-shot.
  const appliedDefault = React.useRef(storedHidden !== null);
  React.useEffect(() => {
    if (appliedDefault.current || !routeMap) return;
    appliedDefault.current = true;
    setHiddenIds(defaultHiddenRouteIds(routeMap.values()));
  }, [routeMap]);
  // Persist on change — but not the transient empty placeholder a first-time user holds before the default
  // is applied, or a reload in that window would strand them on "everything shown".
  React.useEffect(() => {
    if (!appliedDefault.current) return;
    saveHiddenRoutes([...hiddenIds]);
  }, [hiddenIds]);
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

  // Route lines/labels hidden on the map = the user's hiddenIds, plus (when "Active today" is on) every
  // route with NO variant that ran/runs today: none of its patterns has a departure today (via
  // patternSchedule) AND none of its shapes is live. Patternless shapes (no timetable to judge) keep the
  // route. Mirrors the list's ranToday at the route level. Only the line/label layers use this — vehicles
  // gate on live shapes, which an inactive route has none of, so they're already absent.
  const layerHiddenIds = React.useMemo(() => {
    if (!activeToday || !shapeMetaMap || !patternSchedule) return hiddenIds;
    const active = new Set<string>();
    for (const [shapeId, meta] of shapeMetaMap) {
      if (active.has(meta.route_id)) continue;
      const isActive =
        meta.pattern < 0 || // patternless — can't judge, keep
        liveShapeIds.has(shapeId) ||
        departuresRunToday(patternSchedule.get(meta.pattern) ?? [], now);
      if (isActive) active.add(meta.route_id);
    }
    const next = new Set(hiddenIds);
    for (const meta of shapeMetaMap.values())
      if (!active.has(meta.route_id)) next.add(meta.route_id);
    return next;
  }, [activeToday, shapeMetaMap, patternSchedule, liveShapeIds, hiddenIds, now]);

  // A route/vehicle/trip selection isolates the map to just that route's shape (the selected-route highlight
  // draws it) — the base route lines, their labels and per-route arrows all hide, like the vehicle markers.
  const selectedRoute = Boolean(selected.trip || selected.vehicle);

  // Combined route-code labels along shared corridors (owns the routeLabels source + chip images).
  useRouteLabels({
    map,
    routeMap,
    shapesMap,
    shapeMetaMap,
    hiddenIds: layerHiddenIds,
    nightMode,
    networkModes,
    showRouteLabels,
    selectedRoute,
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
    hiddenIds: layerHiddenIds,
    networkModes,
    nightMode,
    mainShapeIds,
    showArrows,
    selectedRoute,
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
    disruptions,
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

  // Follow the selected vehicle on the map while autoFocus is on (re-centres each poll).
  useVehicleFollow({ map, selected, autoFocus, setAutoFocus, vehicleMap });

  // A watched vehicle can finish its run and start a new trip/route while it stays selected.
  // selected.vehicle is only the snapshot from selection time, so when the live feed reports a
  // different trip for the same physical vehicle, swap in the fresh position — this reloads the route
  // and stop timeline for the new run (and, being a new `selected`, re-arms focus). Guarded on tripId
  // so an unchanged trip doesn't churn every poll. Only works when the feed gives a stable vehicle id
  // (the map key falls back to tripId, which itself changes on a new trip).
  React.useEffect(() => {
    const v = selected.vehicle;
    if (!v?.vehicle?.id) return;
    const live = vehicleMap.get(v.vehicle.id);
    if (live && live.trip?.tripId !== v.trip?.tripId) {
      // Syncing an external polled store into the selection; the tripId guard means this fires only on
      // an actual trip change (not every poll), so it can't cascade.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelected((s) => (s.vehicle === v ? { ...s, vehicle: live } : s));
    }
  }, [selected, vehicleMap]);

  const selectedContextValue = React.useMemo(
    () => ({
      selected,
      setSelected,
      autoFocus,
      setAutoFocus,
      focusNonce,
      refocus,
    }),
    // setSelected/setAutoFocus/refocus are stable; selected/autoFocus/focusNonce are the real deps.
    [selected, autoFocus, focusNonce, refocus],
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
    // min-w-[320px]: the smallest width the layout is designed for (the standard mobile floor). Narrower
    // than that, the app holds 320px and the page scrolls horizontally (body overflow) instead of the UI
    // squishing below what it's built for.
    <div className="relative h-screen w-screen min-w-[320px] overflow-hidden">
      <SelectedContext.Provider value={selectedContextValue}>
        <MapContext.Provider value={mapContextValue}>
          <MapSettingsContext.Provider value={settings}>
            {/* Filter + info panels, responsive (desktop floating cards / tablet side panel / mobile
                sheet). Wrapped in the live-data contexts they consume — only consumers re-render, so the
                filter's live-shape churn and the info panel's per-poll vehicle reads stay isolated. */}
            <DisruptionsContext.Provider value={disruptions}>
              <LiveShapesContext.Provider value={liveShapeIds}>
                <VehicleContext.Provider value={vehicleMap}>
                  <ResponsivePanels selected={selected} />
                </VehicleContext.Provider>
              </LiveShapesContext.Provider>
            </DisruptionsContext.Provider>
            <RailTrack />
            <TramTrack />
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
