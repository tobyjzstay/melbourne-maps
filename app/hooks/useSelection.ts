import type { Route } from "@/types/route";
import type { ShapeDetail, ShapePath } from "@/types/shape";
import { Direction, Trip } from "@/types/gtfs";
import maplibregl from "maplibre-gl";
import React from "react";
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
import { getFitPadding, useSheetHalfHeight } from "./useLayoutMode";
import { getTrips } from "../util";

const EMPTY_GEOJSON = { type: "FeatureCollection" as const, features: [] };

/** The layers whose click selects a stop, filtered to the ones on the map.
 *
 *  Precedence is stop, then route-code chip, then line, enforced by hand: every handler under the cursor
 *  fires for the same click, so each yields to everything more specific. Shared because it drifted: the
 *  chip handler never stood down for stops, and since chips and stops both sit on the line, a click on a
 *  stop over a labelled corridor selected the route. */
const stopHitLayers = (map: maplibregl.Map) =>
  [
    LAYERS.stops.circle,
    LAYERS.stops.selectedCircle,
    LAYERS.stops.label,
    LAYERS.stops.selectedLabel,
    LAYERS.stops.platform,
    LAYERS.stops.selectedPlatform,
    // TramTracker overlay circles (debug mode) sit on their trams' line, so without this a click selected
    // the stop and fitted the whole route.
    LAYERS.tramTrackerStops.circle,
  ].filter((id) => map.getLayer(id));

// Everything driven by `selected`: the highlighted-route polyline, on-demand loading of a selected shape's
// geometry (into liveShapeGeom, kept out of shapesMap so the base routes source never rebuilds for a
// variant it doesn't draw), fit-to-selection, and the route-line / empty-map click handlers. Called for
// its effects; it returns nothing.
export function useSelection({
  map,
  selected,
  setSelected,
  routeMap,
  shapesMap,
  shapeDetails,
  ensureShapeDetails,
  ensureRouteShapes,
  tripShapeMap,
  setTripShapeMap,
  disruptedRoutes,
}: {
  /** Route ids with an active disruption; see SyncSections.disruptions. */
  disruptedRoutes: Set<string>;
  /** For a vehicle whose own trip resolves to no shape, so its route's representative line can be
   *  drawn. */
  ensureRouteShapes: (routeIds: Iterable<string>) => Promise<void>;
  /** Returns the records, so a caller can act on them without waiting for the re-render that publishes
   *  them. */
  ensureShapeDetails: (shapeIds: Iterable<string>) => Promise<ShapeDetail[]>;
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  selected: Selected;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  setTripShapeMap: React.Dispatch<
    React.SetStateAction<Map<string, string> | null>
  >;
  shapeDetails: Map<string, ShapeDetail>;
  shapesMap: Map<string, ShapePath> | null;
  tripShapeMap: Map<string, string> | null;
}) {
  // Geometry for selected shapes not in the main-shapes payload. Apart from shapesMap so it never touches
  // route-line rendering.
  const [liveShapeGeom, setLiveShapeGeom] = React.useState<
    Map<string, ShapePath>
  >(new Map());

  // So click handlers see the latest data without re-registering.
  const shapeMetaMapRef = React.useRef(shapeDetails);
  React.useEffect(() => {
    shapeMetaMapRef.current = shapeDetails;
  }, [shapeDetails]);
  const shapesMapRef = React.useRef(shapesMap);
  React.useEffect(() => {
    shapesMapRef.current = shapesMap;
  }, [shapesMap]);
  const liveShapeGeomRef = React.useRef(liveShapeGeom);
  React.useEffect(() => {
    liveShapeGeomRef.current = liveShapeGeom;
  }, [liveShapeGeom]);

  // The on-demand fit effect re-runs on every vehicle poll (tripShapeMap grows), so it fits only when
  // the selection differs from this.
  const fittedSelectionRef = React.useRef<Selected | null>(null);
  // All three matter; see the settle-correction effect.
  const lastFitRef = React.useRef<{
    bounds: [[number, number], [number, number]];
    corrected: boolean;
    selection: Selected;
  } | null>(null);
  // A selection whose shape wasn't loaded when it was made, so it still owes a fit. An archived variant's
  // geometry lands in shapesMap (from its mode's archive request) rather than liveShapeGeom, and the
  // effect's "already loaded, so onClick fitted it" short-circuit swallowed a fit nobody had made: an
  // archived coach variant drew its line 300 km away with the camera left in Melbourne.
  const awaitingFitRef = React.useRef<Selected | null>(null);
  const selectedRef = React.useRef(selected);
  React.useEffect(() => {
    selectedRef.current = selected;
  }, [selected]);

  // Every fit goes through here so `lastFitRef` can't drift from what's on screen.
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

  // The mobile sheet's mid height changes with the selection's content (a disruption banner pushes the
  // list down), so it can settle taller than the fit reserved. When it republishes, re-apply the fit once,
  // and only for the selection the fit was made for: the sheet republishes for many reasons, and
  // re-fitting later would yank the map after the user panned away, or replay a stale route fit under a
  // vehicle selection. Inert off mobile, where sheetHalfHeight stays null.
  const sheetHalfHeight = useSheetHalfHeight();
  React.useEffect(() => {
    if (sheetHalfHeight == null || !map) return;
    const last = lastFitRef.current;
    if (!last || last.corrected || last.selection !== selectedRef.current)
      return;
    last.corrected = true;
    map.fitBounds(last.bounds, { padding: getFitPadding() });
  }, [sheetHalfHeight, map]);

  // Main shapes plus the selected variants loaded on demand, for the highlight and the fit; rendering
  // keeps the main-only shapesMap. Only a selection fetches geometry: headings come with the position now
  // (see types/vehicle.ts), which saved 7.7 MB of a first load.
  const vehicleShapesMap = React.useMemo(() => {
    if (liveShapeGeom.size === 0) return shapesMap;
    const merged = new Map(shapesMap ?? []);
    for (const [id, shapes] of liveShapeGeom)
      if (!merged.has(id)) merged.set(id, shapes);
    return merged;
  }, [shapesMap, liveShapeGeom]);

  // route_id → its highest-scoring held shape (routeRepScore), the same pick the stop layer uses.
  const routeRepShape = React.useMemo(() => {
    const best = new Map<string, { score: number; shapeId: string }>();
    for (const [shapeId, detail] of shapeDetails) {
      if (!detail.routeId) continue;
      const score = routeRepScore(detail);
      const current = best.get(detail.routeId);
      if (!current || score > current.score)
        best.set(detail.routeId, { shapeId, score });
    }
    const out = new Map<string, string>();
    for (const [routeId, pick] of best) out.set(routeId, pick.shapeId);
    return out;
  }, [shapeDetails]);

  // The shape the selection draws, highlights and hatches, resolved once so the polyline, its geometry
  // fetch and the hatch can't disagree.
  //
  // The route fallback is for a vehicle naming no trip at all (a tram the sweep placed but couldn't match,
  // typically at layover): its route is certain from the headboard, so its representative line is drawn.
  // Gated on no tripId: a trip whose shape isn't in tripShapeMap yet must stay unresolved, or the effect
  // below would draw the main line and never fetch the real one.
  const selectedShapeId = React.useMemo(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const feedRouteId = selected.vehicle?.trip?.routeId;
    return (
      selected.trip?.shape_id ??
      (vehicleTripId ? tripShapeMap?.get(vehicleTripId) : undefined) ??
      (!vehicleTripId && feedRouteId
        ? routeRepShape.get(feedRouteId)
        : undefined)
    );
  }, [selected, tripShapeMap, routeRepShape]);

  // A selection standing for a merged variant (a route/variant row, or a vehicle running one, see
  // fansOutToVariant) highlights every shape in the group. No fetch: the selection's detail answer already
  // carries each member's geometry.
  React.useEffect(() => {
    if (shapeDetails.size === 0) return;
    setLiveShapeGeom((previous) => {
      let next: Map<string, ShapePath> | null = null;
      for (const [shapeId, detail] of shapeDetails) {
        if (!detail.path.length) continue;
        if (previous.has(shapeId) || shapesMapRef.current?.has(shapeId))
          continue;
        next ??= new Map(previous);
        next.set(shapeId, detail.path);
      }
      return next ?? previous;
    });
  }, [shapeDetails]);

  const selectedRouteId =
    selected.trip?.route_id ??
    (selectedShapeId ? shapeDetails?.get(selectedShapeId)?.routeId : undefined);

  // The lazy fetch: everything downstream of a selection (the stop timeline, variant icon, services board,
  // merged highlight) reads shape detail, and none is held until asked for.
  //
  // Always the shape, plus the rest of its merged variant when the selection stands for one. The group
  // itself if the selection states it (variantShapeIds), else the whole route, from which
  // mergeGroupShapeIds resolves the group. From search that cost 76 KB on an Alamein selection to learn 20
  // ids it already held. The route is also the fallback for a vehicle with no shape (see routeRepShape).
  const fansOut = fansOutToVariant(selected);
  const knownGroup = selected.variantShapeIds;
  React.useEffect(() => {
    if (selectedShapeId) void ensureShapeDetails([selectedShapeId]);
    if (knownGroup?.length) void ensureShapeDetails(knownGroup);
    else if (selectedRouteId && (fansOut || !selectedShapeId))
      void ensureRouteShapes([selectedRouteId]);
  }, [
    selectedShapeId,
    selectedRouteId,
    knownGroup,
    fansOut,
    ensureShapeDetails,
    ensureRouteShapes,
  ]);
  // Active only, matching the filter rows and the hatch banner: PTV lists planned disruptions against ~200
  // routes, mostly car-park closures months out. The server applies the test (see
  // SyncSections.disruptions).
  const hasDisruption = !!selectedRouteId && disruptedRoutes.has(selectedRouteId);

  // The selected trip's exact shape. A trip_id not in the static GTFS (an out-of-date feed) simply doesn't
  // highlight; only a vehicle naming no trip falls back to its route's line (see selectedShapeId).
  React.useEffect(() => {
    const source = map?.getSource(SOURCES.selectedRoute) as
      maplibregl.GeoJSONSource | undefined;
    if (!source) return;
    const clear = () => {
      source.setData(EMPTY_GEOJSON);
    };

    const shapeId = selectedShapeId;
    if (!shapeId) {
      clear();
      return;
    }

    // A variant selection highlights the whole group (express, all-stops, reissues, platform variants). A
    // clicked departure keeps to its own shape: it names one service. Ticks follow the same split.
    const groupShapeIds =
      shapeDetails && fansOutToVariant(selected)
        ? mergeGroupShapeIds(shapeId, shapeDetails)
        : [shapeId];

    // The vehicle's own route arrives with the selection (VehicleMeta.routeId, resolved server-side from
    // its trip's shape; the feed's raw route_id is the route number for buses). Before shapeDetails, which
    // is empty for the ~380ms its fetch takes while the geometry is already resident, so the line drew in
    // COLORS.unknown red meanwhile. Gated on routeMap holding it, so an unresolvable id falls through
    // rather than pinning the unknown colour. Mirrors knownFeedRoute in app/map/stops.tsx.
    const vehicleRouteId = selected.vehicle?.trip?.routeId ?? undefined;
    const routeId =
      selected.trip?.route_id ??
      (vehicleRouteId && routeMap?.has(vehicleRouteId)
        ? vehicleRouteId
        : undefined) ??
      shapeDetails?.get(shapeId)?.routeId;
    const route = routeId ? routeMap?.get(routeId) : undefined;
    const color = route ? getRouteColors(route).color : COLORS.unknown.color;
    // A PTV "double line" service (MSG p.166: Stony Point, Flemington Racecourse), drawn with a white
    // centre stripe as on the base map.
    const double = !!routeId && DOUBLE_LINE_ROUTE_IDS.has(routeId);

    const features = [];
    const seenGeom = new Set<ShapePath>(); // reissues sharing a geometry share the array
    for (const sid of groupShapeIds) {
      const shapes = vehicleShapesMap?.get(sid);
      if (!shapes || seenGeom.has(shapes)) continue;
      seenGeom.add(shapes);
      const coordinates = lineCoords(shapes);
      if (coordinates.length < 2) continue;
      // Hatched while the route is disrupted; per route, so every shape of the selection hatches together.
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
  }, [
    map,
    selected,
    selectedShapeId,
    tripShapeMap,
    vehicleShapesMap,
    shapeDetails,
    routeMap,
    hasDisruption,
  ]);

  // When the selection changes to a shape not yet in shapesMap, fit the map to it once it arrives. A
  // vehicle whose trip_id isn't in tripShapeMap yet is resolved through the trips endpoint first.
  React.useEffect(() => {
    const vehicleTripId = selected.vehicle?.trip?.tripId;
    const shapeId = selectedShapeId;

    // At most once per selection: this re-runs on every poll, and must not re-pan then.
    const isNewSelection = fittedSelectionRef.current !== selected;
    // A vehicle is focused and followed by useVehicleFollow; only a route-line selection fits to its
    // shape. The shape is still fetched below to draw the highlight.
    const fitToShape = isNewSelection && !selected.vehicle;

    // A trip_id whose shape isn't resolved yet: fetch the trip.
    if (
      !shapeId &&
      vehicleTripId &&
      tripShapeMap &&
      !tripShapeMap.has(vehicleTripId)
    ) {
      let cancelled = false;
      getTrips({ tripIds: [vehicleTripId] }).then((trips) => {
        if (cancelled) return;
        const trip = trips[0];
        if (trip?.shapeId) {
          setTripShapeMap((prev) => {
            const next = new Map(prev ?? []);
            next.set(vehicleTripId, trip.shapeId!);
            return next;
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    if (!shapeId || !shapesMap) return;
    // Normally the selection's onClick already fitted; one made before the geometry existed still owes it.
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
    // Whoever supplies it (the fetch, or the archive request the selection triggered) owes a fit.
    awaitingFitRef.current = selected;

    // Fit to the live geometry (onClick only sees shapesMap), but don't refetch it into shapesMap: that
    // rebuilds the whole routes source for a variant routes-line doesn't draw. Metro and regional vehicles
    // often run one.
    const live = liveShapeGeom.get(shapeId);
    if (live) {
      if (fitToShape) {
        fittedSelectionRef.current = selected;
        const bounds = shapeBounds(live);
        if (bounds) fitTo(bounds);
      }
      return;
    }

    // Cold shape: the selection already asked for its detail (ensureShapeDetails), which lands in
    // liveShapeGeom and re-runs this effect into the `live` branch. Read as state, not refs, so it re-runs.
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

  // Select a shape: build the synthetic Trip its detail describes, then fit to it. Fetches the detail
  // first: a drawn line carries only its render fields (see ShapeRender), and the trip_id, headsign and
  // direction live in the lazy detail. Assuming it held made clicking any unselected route do nothing.
  const selectShape = React.useCallback(
    async (shapeId: string) => {
      // From what the load returns: the ref syncs in an effect that hasn't run when this await resolves.
      const meta =
        shapeMetaMapRef.current?.get(shapeId) ??
        (await ensureShapeDetails([shapeId]))[0];
      if (!meta) return;
      const trip: Trip = {
        trip_id: meta.tripId,
        route_id: meta.routeId as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      setSelected({ trip });
      const shapes = shapesMapRef.current?.get(shapeId);
      const bounds = shapes ? shapeBounds(shapes) : null;
      // Next frame, so the sheet swaps to the details view and republishes its shorter mid height first.
      if (bounds) requestAnimationFrame(() => fitTo(bounds));
    },
    [setSelected, fitTo, ensureShapeDetails],
  );

  // Click a route-code chip → select the line it names. Where lines overlap no pixel of track belongs to
  // one route, but the chips can be told apart. The label is one image, so un-rotate the click into its
  // frame: the chips are a fixed-width row in `routes` order, so the x offset gives the slot. Same
  // geometry as makeLabelImage and the layout's sizeOf.
  React.useEffect(() => {
    if (!map) return;
    // A chip is ~18px wide, but a corridor bends, so allow a few px when asking what line is under it.
    const LABEL_HIT_PAD = 8;
    const chipHeight = MAP.stroke.routeIdentifier;
    const chipWidth = BOX.width * (chipHeight / BOX.height);
    const enter = () => void (map.getCanvas().style.cursor = "pointer");
    const leave = () => void (map.getCanvas().style.cursor = "");
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      const feature = e.features?.[0];
      // A stop under the cursor outranks the chip (see stopHitLayers): do nothing and let its handler run.
      if (
        map.queryRenderedFeatures(e.point, { layers: stopHitLayers(map) })
          .length > 0
      )
        return;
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
      // icon-rotation-alignment is "map", so the screen angle is icon-rotate plus the map bearing.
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
      // Resolve the chip to a line actually drawn under it, not by looking the route up in shapeDetails: a
      // tram route has several main shapes (short workings, depot runs), and clicking "70" selected 70a,
      // which isn't on the map, so nothing highlighted.
      const box: [maplibregl.PointLike, maplibregl.PointLike] = [
        [e.point.x - LABEL_HIT_PAD, e.point.y - LABEL_HIT_PAD],
        [e.point.x + LABEL_HIT_PAD, e.point.y + LABEL_HIT_PAD],
      ];
      // On the feature's own route_id (see buildRoutesGeoJSON); shape detail is lazy and empty for an
      // unselected line.
      const shapeId = map
        .queryRenderedFeatures(box, { layers: [LAYERS.routes.line] })
        .find((feature) => feature.properties?.route_id === routeId)?.properties
        ?.shape_id as string | undefined;
      // Nothing of that route drawn here: don't guess at a shape the user can't see.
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

  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapLayerMouseEvent) => {
      // Anything more specific under the cursor wins (both handlers fire and the last setSelected wins):
      // stops, incl. the selected-stop layer (the only circles drawn with stops off), and route-code
      // chips, since the line under a chip belongs to several routes and MapLibre reports whichever it
      // likes.
      const preferred = [...stopHitLayers(map), LAYERS.routeLabels.code].filter(
        (id) => map.getLayer(id),
      );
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

  React.useEffect(() => {
    if (!map) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      // Every layer with its own click handler, or this fires on the same click and deselects what it
      // selected. The selected-stop/-fill layers because with stops off a selected station renders only
      // through them.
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
}
