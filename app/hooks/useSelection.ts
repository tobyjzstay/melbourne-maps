import { Direction, Route, Shape, Trip } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import React from "react";
import { useLiveTrams } from "../lib/live-trams";
import { COLORS, MAP } from "../constants";
import { shapeBounds } from "../lib/geo";
import { LAYERS, SOURCES } from "../lib/map-layers";
import { DOUBLE_LINE_ROUTE_IDS } from "../lib/map-setup";
import { lineCoords } from "../lib/route-geojson";
import { getRouteColors } from "../lib/routes";
import {
  fansOutToVariant,
  mergeGroupShapeIds,
  routeRepScore,
} from "../lib/variants";
import { BOX } from "../components/RouteIcon";
import type { Selected } from "../map/maps";
import { countActiveDisruptions } from "../lib/disruptions";
import type { DisruptionIndex } from "./useDisruptions";
import { getFitPadding, useSheetHalfHeight } from "./useLayoutMode";
import {
  getShapeById,
  getShapesByIds,
  getTripsByIds,
  ShapeMeta,
} from "../util";

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };

// Everything driven by the current `selected`: the highlighted-route polyline (+ debug vertices), the
// on-demand loading of a selected shape's geometry (into liveShapeGeom, kept out of shapesMap so the
// base routes source never rebuilds for a variant it doesn't draw), the fit-to-selection panning, and
// the route-line / empty-map click handlers. Returns `vehicleShapesMap` (main shapes + the live
// variants loaded here), which the Vehicles layer needs for headings + fit-bounds.
export function useSelection({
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
}: {
  debugMode: boolean;
  // Service alerts, indexed by route/stop. Drives the hatched selected-route highlight (a selected
  // trip/vehicle whose route has ≥1 disruption is drawn hatched).
  disruptions: DisruptionIndex;
  liveShapeIds: Set<string>;
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  setTripShapeMap: React.Dispatch<
    React.SetStateAction<Map<string, string> | null>
  >;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripShapeMap: Map<string, string> | null;
}) {
  // Geometry for live vehicles' actual shapes (often non-"main" variants absent from the main-shapes
  // payload). Kept separate from shapesMap so it never affects route-line rendering — used only for
  // vehicle heading + fit-bounds + the selected-route highlight.
  const [liveShapeGeom, setLiveShapeGeom] = React.useState<
    Map<string, Shape[]>
  >(new Map());

  // Refs so click handlers always see the latest data without re-registering.
  const shapeMetaMapRef = React.useRef(shapeMetaMap);
  React.useEffect(() => {
    shapeMetaMapRef.current = shapeMetaMap;
  }, [shapeMetaMap]);
  const shapesMapRef = React.useRef(shapesMap);
  React.useEffect(() => {
    shapesMapRef.current = shapesMap;
  }, [shapesMap]);
  const liveShapeGeomRef = React.useRef(liveShapeGeom);
  React.useEffect(() => {
    liveShapeGeomRef.current = liveShapeGeom;
  }, [liveShapeGeom]);

  // Track in-flight shape fetches so we don't double-fetch the same shape_id.
  const loadingShapeIdsRef = React.useRef(new Set<string>());
  const loadingLiveShapesRef = React.useRef(new Set<string>());

  // The `selected` we last fit the map to. The on-demand fit effect re-runs whenever
  // tripShapeMap grows (every vehicle poll), so we fit only when this differs — i.e.
  // on a genuine new selection — never on a routine position update.
  const fittedSelectionRef = React.useRef<Selected | null>(null);
  // The last fit: its bounds, the selection it was for, and whether the settle-correction below has
  // already been spent on it. All three matter — see the effect.
  const lastFitRef = React.useRef<{
    bounds: [[number, number], [number, number]];
    corrected: boolean;
    selection: Selected;
  } | null>(null);
  // A selection whose shape was NOT loaded when it was made, and which therefore still owes a fit.
  //
  // selectVariant fits only when the geometry is already in shapesMap and delegates the rest to the
  // on-demand effect below — "the on-demand effect in maps.tsx fetches it and calls fitBounds once it
  // arrives". That held while every cold shape came from getShapeById. An ARCHIVED variant's geometry
  // comes from its mode's archive request instead, fetched because the selection asked for it, so it
  // lands in shapesMap rather than liveShapeGeom — and the effect's "already loaded, onClick fit it"
  // short-circuit then swallowed the fit that nobody had performed. Selecting an archived coach variant
  // drew its line 300 km away and left the camera in Melbourne.
  const awaitingFitRef = React.useRef<Selected | null>(null);
  const selectedRef = React.useRef(selected);
  React.useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  // Every fit goes through here so `lastFitRef` can't drift from what's actually on screen.
  const fitTo = React.useCallback(
    (bounds: [[number, number], [number, number]]) => {
      lastFitRef.current = {
        selection: selectedRef.current,
        bounds,
        corrected: false,
      };
      map?.fitBounds(bounds, { padding: getFitPadding() });
    },
    [map],
  );

  // The mobile sheet's mid height isn't known when a fit first runs, and it CHANGES with the selection's
  // content — a stop with disruption/special-event banners pushes its list down, so the sheet settles
  // taller than the fit reserved for, leaving the feature hidden behind it. When the sheet republishes,
  // re-apply the fit against the corrected padding.
  //
  // Strictly ONCE, and only for the selection the fit was made for. Without those two guards this is a
  // camera that grabs control back at arbitrary later moments: the sheet re-publishes its height for all
  // sorts of reasons, and re-fitting then would yank the map after the user had panned away, or worse,
  // re-apply a stale ROUTE fit while a VEHICLE is selected (vehicle selections never set this — they're
  // followed by useVehicleFollow — so the stale entry would be whatever route was fitted before it).
  // Off mobile it's inert anyway: sheetHalfHeight stays null there.
  const sheetHalfHeight = useSheetHalfHeight();
  React.useEffect(() => {
    if (sheetHalfHeight == null || !map) return;
    const last = lastFitRef.current;
    if (!last || last.corrected || last.selection !== selectedRef.current)
      return;
    last.corrected = true;
    map.fitBounds(last.bounds, { padding: getFitPadding() });
  }, [sheetHalfHeight, map]);

  // Batch-load geometry for live vehicles' shapes that aren't already available
  // (main shapes live in shapesMap). Without this, vehicles on non-"main" shape
  // variants — most trams and trains — have no geometry to infer a heading from.
  React.useEffect(() => {
    const missing = [...liveShapeIds].filter(
      (id) =>
        !shapesMapRef.current?.has(id) &&
        !liveShapeGeomRef.current.has(id) &&
        !loadingLiveShapesRef.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => loadingLiveShapesRef.current.add(id));
    let cancelled = false;
    getShapesByIds(missing).then((loaded) => {
      missing.forEach((id) => loadingLiveShapesRef.current.delete(id));
      if (cancelled || loaded.size === 0) return;
      setLiveShapeGeom((prev) => {
        const next = new Map(prev);
        for (const [id, shapes] of loaded) next.set(id, shapes);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [liveShapeIds]);

  // Geometry passed to Vehicles for heading + fit-bounds: main shapes plus any
  // live variants loaded above. Rendering keeps using main-only shapesMap.
  const vehicleShapesMap = React.useMemo(() => {
    if (liveShapeGeom.size === 0) return shapesMap;
    const merged = new Map(shapesMap ?? []);
    for (const [id, shapes] of liveShapeGeom)
      if (!merged.has(id)) merged.set(id, shapes);
    return merged;
  }, [shapesMap, liveShapeGeom]);

  // Does the selected service's route have an active disruption? Derived as a stable boolean so the 60s
  // disruptions poll only rebuilds the highlight when this actually flips (not on every poll). Drives the
  // hatched treatment below — the selected-state equivalent of the base map's non-main tram hatching.
  // route_id → its representative shape: a "main" shape first, then the most-served pattern. Same choice
  // the stop layer makes for the same reason (see routeRepTrip in stops.tsx).
  const routeRepShape = React.useMemo(() => {
    const best = new Map<string, { score: number; shapeId: string }>();
    if (shapeMetaMap)
      for (const [shapeId, meta] of shapeMetaMap) {
        if (!meta.route_id) continue;
        const score = routeRepScore(meta);
        const cur = best.get(meta.route_id);
        if (!cur || score > cur.score)
          best.set(meta.route_id, { shapeId, score });
      }
    const out = new Map<string, string>();
    for (const [routeId, pick] of best) out.set(routeId, pick.shapeId);
    return out;
  }, [shapeMetaMap]);

  // The shape the selection draws, highlights and hatches. Resolved once so the polyline, its geometry
  // fetch and the disruption hatch can't disagree about which line is selected.
  //
  // The last fallback is for a vehicle that names NO trip at all — a tram the sweep placed but couldn't
  // match, most visibly one at layover, for which TramTracker publishes zero stop predictions. Its route
  // is still certain (the headboard states it), so the route's representative line is drawn rather than
  // nothing. The stop layer already fell back this way, which is why such a tram used to show stops with
  // no line through them.
  //
  // Gated on there being no tripId: a vehicle that HAS one whose shape simply isn't in tripShapeMap yet
  // must stay unresolved here, or the effect below would draw the route's main line and never fetch the
  // trip to find the real one.
  //
  // The SWEEP's shape comes first for a tram, ahead of the one its GTFS trip implies. The sweep scores the
  // route's variants against the tram's own stops (see matchTramTrip), so its answer is the one that
  // distinguishes a truncated working from the full-length pattern — and it is already in this store, no
  // fetch required. Reading the trip's shape first meant drawing the full route and then swapping to the
  // scored one a round trip later, once the panel had injected it: two renders, and the first one wrong.
  const liveTrams = useLiveTrams(false);
  const selectedShapeId = React.useMemo(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const feedRouteId = selected.vehicle?.trip?.routeId;
    const fleetNumber = selected.vehicle?.vehicle?.id;
    const swept = fleetNumber
      ? liveTrams.byFleet.get(String(fleetNumber))?.shapeId
      : null;
    return (
      selected.trip?.shape_id ??
      swept ??
      (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined) ??
      (!vehicleTripId && feedRouteId
        ? routeRepShape.get(feedRouteId)
        : undefined)
    );
  }, [selected, tripShapeMap, routeRepShape, liveTrams]);

  // A selection that stands for a whole merged VARIANT — a route/variant row, or a live vehicle running
  // it (see fansOutToVariant) — highlights every shape in the group. Fetch any of those not already held
  // (main shapes are in shapesMap) so each polyline draws, with its own ticks (route-ticks emits for the
  // same drawable set). A clicked departure draws only its own shape, loaded by the fit effect below.
  React.useEffect(() => {
    if (!shapeMetaMap || !fansOutToVariant(selected)) return;
    if (!selectedShapeId) return;
    const group = mergeGroupShapeIds(selectedShapeId, shapeMetaMap);
    const missing = group.filter(
      (id) =>
        !shapesMapRef.current?.has(id) &&
        !liveShapeGeomRef.current.has(id) &&
        !loadingShapeIdsRef.current.has(id),
    );
    if (missing.length === 0) return;
    missing.forEach((id) => loadingShapeIdsRef.current.add(id));
    let cancelled = false;
    getShapesByIds(missing).then((loaded) => {
      missing.forEach((id) => loadingShapeIdsRef.current.delete(id));
      if (cancelled || loaded.size === 0) return;
      setLiveShapeGeom((prev) => {
        const next = new Map(prev);
        for (const [id, shapes] of loaded)
          if (!next.has(id)) next.set(id, shapes);
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [selected, selectedShapeId, shapeMetaMap]);

  const selectedRouteId =
    selected.trip?.route_id ??
    (selectedShapeId
      ? shapeMetaMap?.get(selectedShapeId)?.route_id
      : undefined);
  // ACTIVE only, matching the filter rows and the hatch banner: planned works alone don't mark the line.
  // Merely "has an entry in byRouteId" would hatch almost every selection — the PTV source lists planned
  // disruptions against ~200 routes, most of them car-park closures months out.
  const hasDisruption =
    countActiveDisruptions(
      (selectedRouteId && disruptions.byRouteId.get(selectedRouteId)) || [],
    ) > 0;

  // Draw the selected-route highlight — the selected trip's exact shape. A selected
  // vehicle carries no trip object, so resolve its shape via the vehicle's trip_id
  // (same as buses). If the trip_id isn't in the static GTFS (an out-of-date feed),
  // it simply doesn't highlight — we never guess or fall back to the whole route.
  React.useEffect(() => {
    const source = map?.getSource(SOURCES.selectedRoute) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const debugSource = map?.getSource(SOURCES.debug) as
      maplibregl.GeoJSONSource | undefined;
    const clear = () => {
      source.setData(EMPTY_GEOJSON);
      debugSource?.setData(EMPTY_GEOJSON);
    };

    const shapeId = selectedShapeId;
    if (!shapeId) {
      clear();
      return;
    }

    // A VARIANT selection — a route/variant from the list, or a live vehicle running one — highlights the
    // whole parent-group (express + all-stops + reissues + platform variants). A clicked DEPARTURE keeps
    // to its own shape: it names one service, not the variant. Ticks follow the same split.
    const groupShapeIds =
      shapeMetaMap && fansOutToVariant(selected)
        ? mergeGroupShapeIds(shapeId, shapeMetaMap)
        : [shapeId];

    const routeId =
      selected.trip?.route_id ?? shapeMetaMap?.get(shapeId)?.route_id;
    const route = routeId ? routeMap?.get(routeId) : undefined;
    const color = route ? getRouteColors(route).color : COLORS.unknown.color;
    // A "double line" service (p.166): Stony Point / Flemington Racecourse. Drawn with a white centre
    // stripe (via selected-route-double), matching how it renders on the base map. Per route_id, so it
    // applies to every shape of the route.
    const double = !!routeId && DOUBLE_LINE_ROUTE_IDS.has(routeId);

    const features = [];
    const seenGeom = new Set<Shape[]>(); // dedup reissues sharing a geometry (same array instance)
    for (const sid of groupShapeIds) {
      const shapes = vehicleShapesMap?.get(sid);
      if (!shapes || seenGeom.has(shapes)) continue;
      seenGeom.add(shapes);
      const coordinates = lineCoords(shapes);
      if (coordinates.length < 2) continue;
      // A selected trip/vehicle whose route has ≥1 disruption is drawn hatched (via selected-route-hatch)
      // — a selected-only cue that this service is disrupted. Per-route, so every shape of the selection
      // hatches together.
      const hatched = hasDisruption;
      features.push({
        type: "Feature",
        properties: { color, hatched, double },
        geometry: { type: "LineString", coordinates },
      });
    }
    if (features.length === 0) {
      clear();
      return;
    }

    source.setData({
      type: "FeatureCollection",
      features,
    } as Parameters<typeof source.setData>[0]);

    // Debug: one numbered dot per vertex of the primary selected shape. Opt-in — otherwise empty.
    const primary = vehicleShapesMap?.get(shapeId);
    const primaryCoords = primary ? lineCoords(primary) : [];
    debugSource?.setData(
      debugMode
        ? {
            type: "FeatureCollection",
            features: primaryCoords.map((coord, index) => ({
              type: "Feature",
              properties: { index },
              geometry: { type: "Point", coordinates: coord },
            })),
          }
        : EMPTY_GEOJSON,
    );
  }, [
    map,
    selected,
    selectedShapeId,
    tripShapeMap,
    vehicleShapesMap,
    shapeMetaMap,
    routeMap,
    debugMode,
    hasDisruption,
  ]);

  // When selection changes to a shape not yet in shapesMap, fetch it on demand
  // and fit the map to it once it arrives. If the selected vehicle's trip_id is
  // not yet in tripShapeMap, resolve it first via the trips endpoint.
  React.useEffect(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId = selectedShapeId;

    // Fit the map at most once per selection. This effect also re-runs on every poll
    // (tripShapeMap grows as vehicles come and go), and we must not re-pan/zoom then.
    const isNewSelection = fittedSelectionRef.current !== selected;
    // A selected vehicle zooms onto the vehicle itself, not the whole route — so only
    // fit-to-shape for a trip (route-line) selection. The shape is still fetched below
    // to draw the highlighted line.
    const fitToShape = isNewSelection && !selected.vehicle;

    // A selected vehicle is focused (and followed) by useVehicleFollow, not here — this effect only
    // fits route-line selections and loads the highlighted shape.

    // trip_id known but shape not resolved yet — fetch the trip to get shape_id
    if (
      !shapeId &&
      vehicleTripId &&
      tripShapeMap &&
      !tripShapeMap.has(vehicleTripId)
    ) {
      let cancelled = false;
      getTripsByIds([vehicleTripId]).then((trips) => {
        if (cancelled) return;
        const trip = trips[0];
        if (trip?.shape_id) {
          setTripShapeMap((prev) => {
            const next = new Map(prev ?? []);
            next.set(vehicleTripId, trip.shape_id!);
            return next;
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (!shapeId || !shapesMap) return;
    // Already loaded. Normally a trip's onClick fit to it (a vehicle flies to itself) and there is
    // nothing to do — but if this selection was made BEFORE the geometry existed, the fit is still owed.
    const loaded = shapesMap.get(shapeId);
    if (loaded) {
      if (fitToShape && awaitingFitRef.current === selected) {
        awaitingFitRef.current = null;
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(loaded);
        if (bounds) fitTo(bounds);
      }
      return;
    }
    // Not loaded: whoever supplies it — the fetch below, or the archive request the selection triggered
    // — owes this selection a fit.
    awaitingFitRef.current = selected;

    // A live vehicle's shape is already loaded in liveShapeGeom (for its marker /
    // heading). Fit to it — onClick couldn't, it only sees shapesMap — but do NOT
    // refetch it into shapesMap: that rebuilds the entire routes source (setData over
    // every shape) for a variant that routes-line doesn't even draw (is_main only).
    // This is the main extra cost of selecting a metro/regional vehicle, which often
    // runs a non-main shape (trams/buses run main shapes, so they never hit this).
    const live = liveShapeGeom.get(shapeId);
    if (live) {
      if (fitToShape) {
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(live);
        if (bounds) fitTo(bounds);
      }
      return;
    }

    // Cold shape (e.g. a variant/route-line click on an unloaded, non-live shape) — fetch it into
    // liveShapeGeom, NOT shapesMap. shapesMap drives the routes source and the corridor-label memo,
    // both of which would rebuild across every shape (a large lag spike) for a variant that
    // routes-line doesn't even draw. The selected-route highlight reads vehicleShapesMap (shapesMap
    // + liveShapeGeom), so the polyline still renders; the labels stay untouched.
    if (loadingShapeIdsRef.current.has(shapeId)) return;
    let cancelled = false;
    loadingShapeIdsRef.current.add(shapeId);
    getShapeById(shapeId).then((shapes) => {
      loadingShapeIdsRef.current.delete(shapeId);
      if (cancelled || !shapes) return;
      setLiveShapeGeom((prev) => {
        if (prev.has(shapeId)) return prev;
        const next = new Map(prev);
        next.set(shapeId, shapes);
        return next;
      });
      if (fitToShape) {
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(shapes);
        if (bounds) fitTo(bounds);
      }
    });
    return () => {
      cancelled = true;
    };
    // `shapesMap` / `liveShapeGeom` are read as STATE here, not through their refs, so this effect
    // re-runs when the geometry it's waiting for actually lands. It used to read the refs with only
    // [selected, tripShapeMap, ...] as deps, which stranded the fit: on a variant/route click the loader
    // effect above marks the shape in `loadingShapeIdsRef` first, so this effect returned at that guard
    // without fitting — and then never re-ran when setLiveShapeGeom resolved, because the ref read is
    // invisible to React. The pan only happened on the next unrelated re-run (a poll resolving a NEW
    // trip_id mutates tripShapeMap — every 5s at best, never if no new trip appears), so the line drew
    // immediately and the map panned ten-plus seconds later, or not at all. `fittedSelectionRef` still
    // guarantees one fit per selection, so the extra re-runs are cheap no-ops.
  }, [
    selected,
    selectedShapeId,
    tripShapeMap,
    map,
    setTripShapeMap,
    shapesMap,
    liveShapeGeom,
    fitTo,
  ]);

  // Select a shape: build the synthetic Trip its meta describes, then fit to it. Shared by the two ways
  // of picking a line — clicking the line, and clicking its code chip.
  const selectShape = React.useCallback(
    (shapeId: string) => {
      const meta = shapeMetaMapRef.current?.get(shapeId);
      if (!meta) return;
      const trip: Trip = {
        trip_id: meta.trip_id,
        route_id: meta.route_id as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      setSelected({ trip });
      const shapes = shapesMapRef.current?.get(shapeId);
      const bounds = shapes ? shapeBounds(shapes) : null;
      // Defer one frame so the sheet swaps to the details view and republishes its (shorter) mid height
      // first — otherwise the fit clears the taller filters height. See getFitPadding / selectVariant.
      if (bounds) requestAnimationFrame(() => fitTo(bounds));
    },
    [setSelected, fitTo],
  );

  // Click a route-code label → select the line that chip names.
  //
  // This exists BECAUSE clicking the line is ambiguous where lines overlap: a merged label is drawn
  // precisely when several routes share a corridor, so on the track itself there is no pixel that belongs
  // to one of them. The chips are separate, so they can be told apart.
  //
  // Which chip: the label is one image, so MapLibre only reports that the label was hit. The chips are a
  // fixed-width row in `routes` order, drawn centred on the feature and rotated to the corridor's
  // bearing — so un-rotate the click into the label's own frame and the x offset says which slot it
  // landed in. Same geometry makeLabelImage draws with, and the same sizeOf the layout collides with.
  React.useEffect(() => {
    if (!map) return;
    // A chip is ~18px wide and the label is centred on its line, but a corridor bends — so allow a few
    // px either way when asking what line is under the chip.
    const LABEL_HIT_PAD = 8;
    const chipHeight = MAP.stroke.routeIdentifier;
    const chipWidth = BOX.width * (chipHeight / BOX.height);
    const enter = () => void (map.getCanvas().style.cursor = "pointer");
    const leave = () => void (map.getCanvas().style.cursor = "");
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      const feature = e.features?.[0];
      if (!feature?.properties) return;
      let routeIds: string[];
      try {
        routeIds = JSON.parse(feature.properties.routes as string);
      } catch {
        return;
      }
      if (routeIds.length === 0) return;
      const geometry = feature.geometry;
      if (geometry.type !== "Point") return;
      const centre = map.project(geometry.coordinates as [number, number]);
      // icon-rotation-alignment is "map", so the icon turns with the map as well as by its own
      // icon-rotate. Screen angle is the sum; bearing is 0 today but costs nothing to respect.
      const angle =
        ((feature.properties.rotate as number) + map.getBearing()) *
        (Math.PI / 180);
      const dx = e.point.x - centre.x;
      const dy = e.point.y - centre.y;
      // Rotate the click back into the label's frame (inverse of a clockwise screen rotation).
      const localX = dx * Math.cos(angle) + dy * Math.sin(angle);
      const width = routeIds.length * chipWidth + (routeIds.length - 1);
      const slot = Math.min(
        routeIds.length - 1,
        Math.max(0, Math.floor((localX + width / 2) / (chipWidth + 1))),
      );
      const routeId = routeIds[slot];
      // Resolve the chip to a line that is ACTUALLY DRAWN under it, by asking what the route layer is
      // rendering there and keeping the feature belonging to this chip's route.
      //
      // Not by looking the route up in shapeMetaMap: a tram route has several "main" shapes — the line
      // plus its short workings and depot runs — and the first one that scan finds is whichever the map
      // happened to store first. Clicking the "70" chip selected 70a, a variant that isn't on the map at
      // all, so the map highlighted nothing and the panel described a service the user never picked.
      // The label sits ON the line it names, so the rendered feature under the cursor is the answer, and
      // it can only ever be something visible.
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - LABEL_HIT_PAD, e.point.y - LABEL_HIT_PAD],
        [e.point.x + LABEL_HIT_PAD, e.point.y + LABEL_HIT_PAD],
      ];
      const shapeId = map
        .queryRenderedFeatures(box, { layers: [LAYERS.routes.line] })
        .map((f) => f.properties?.shape_id as string | undefined)
        .find(
          (id) =>
            !!id && shapeMetaMapRef.current?.get(id)?.route_id === routeId,
        );
      // Nothing of that route drawn here — leave the selection alone rather than guess at a shape the
      // user can't see.
      if (shapeId) selectShape(shapeId);
    };
    const layer = LAYERS.routeLabels.code;
    map.on("click", layer, handler);
    map.on("mouseenter", layer, enter);
    map.on("mouseleave", layer, leave);
    return () => {
      map.off("click", layer, handler);
      map.off("mouseenter", layer, enter);
      map.off("mouseleave", layer, leave);
    };
  }, [map, selectShape]);

  // Click a route line → select it and highlight it.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      // Anything more specific under the cursor takes precedence, because both handlers fire for the
      // same click and the last setSelected wins.
      //
      // Stops (and the selected-stop layer, the only stop circles drawn when stops are toggled off):
      // let their own handler select the stop rather than the line beneath it.
      //
      // Route-code labels: a label is drawn along a SHARED corridor, so the line under it belongs to
      // several routes at once and this handler picks whichever of them MapLibre happens to report
      // first. Clicking the "70" chip and landing on route 75 is not a coin toss worth having — the
      // label handler knows which chip was hit, so it wins outright. This is the reason the chips are
      // clickable in the first place.
      const preferred = [
        LAYERS.stops.circle,
        LAYERS.stops.selectedCircle,
        // The TramTracker overlay's circles are stop circles too (debug mode, plus the one drawn for a
        // selected TramTracker-only stop in any mode) — and they sit ON the line their trams run along,
        // so without this a click on one selected the stop AND fitted the whole route into view.
        LAYERS.tramTrackerStops.circle,
        LAYERS.tramTrackerStops.selectedCircle,
        LAYERS.routeLabels.code,
      ].filter((id) => map.getLayer(id));
      if (
        preferred.length > 0 &&
        map.queryRenderedFeatures(e.point, { layers: preferred }).length > 0
      )
        return;
      const feature = e.features?.[0];
      if (!feature?.properties) return;
      selectShape(feature.properties.shape_id as string);
    };
    map.on("click", LAYERS.routes.line, handler);
    return () => {
      map.off("click", LAYERS.routes.line, handler);
    };
  }, [map, selectShape]);

  // Click on empty map → deselect.
  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      // Anything with its own click handler has to be listed here, or this fires on the same click and
      // deselects whatever that handler just selected. rail-stations-fill was the original case (clicking
      // a station hull would select then immediately deselect it); the selected-stop/-fill layers because
      // when stops are toggled off a selected station's platforms and hull render only through those.
      //
      // The LABEL layers joined that list when they became clickable: a stop name, a "Platform 3", a
      // station name and a route-code chip all select something now, so a click landing on one is not a
      // click on empty map.
      const layers = [
        LAYERS.routes.line,
        LAYERS.routeLabels.code,
        LAYERS.stops.circle,
        LAYERS.stops.selectedCircle,
        LAYERS.stops.label,
        LAYERS.stops.selectedLabel,
        LAYERS.stops.platform,
        LAYERS.stops.selectedPlatform,
        LAYERS.railStations.fill,
        LAYERS.railStations.selectedFill,
        LAYERS.railStations.label,
        LAYERS.railStations.selectedLabel,
      ].filter((id) => map.getLayer(id));
      const features = map.queryRenderedFeatures(e.point, { layers });
      if (features.length === 0) setSelected({});
    };
    map.on("click", handler);
    return () => {
      map.off("click", handler);
    };
  }, [map, setSelected]);

  // selectedShapeId goes out so the vehicle layer can pin itself to the same variant this draws — a
  // vehicle's shape is resolved here (sweep first, then its trip), and nowhere else knows it.
  return { vehicleShapesMap, selectedShapeId };
}
