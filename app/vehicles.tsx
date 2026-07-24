import { Route, Shape } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings";
import maplibregl from "maplibre-gl";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COLORS, VEHICLES } from "./constants";
import { bearingAlongShape, Cardinal, toCardinal } from "./lib/geo";
import { MODES } from "./lib/modes";
import { VariantKind, variantSuffix } from "./lib/variants";
import { MapContext, MarkersMapContext, Selected } from "./maps";
import { Icon, iconBox } from "./route-icon";
import { getRouteColors, getZIndex, routeZOrder, shapeBounds, ShapeMeta, ZIndexLayer } from "./util";

const MODE_COLORS: Map<string, string> = new Map(MODES.map((m) => [m.feed, m.color]));

// Sorted {lat,lon} path per shape geometry, cached so headings for hundreds of
// live vehicles don't re-sort and re-allocate the full polyline every render.
// Keyed by the Shape[] reference (stable per shape in the shape maps).
const pathCache = new WeakMap<Shape[], { lat: number; lon: number }[]>();
function preparePath(shapes: Shape[]): { lat: number; lon: number }[] {
  let path = pathCache.get(shapes);
  if (!path) {
    path = shapes
      .slice()
      .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
      .map((s) => ({ lat: s.shape_pt_lat, lon: s.shape_pt_lon }));
    pathCache.set(shapes, path);
  }
  return path;
}

// The GTFS-R feed carries no bearing, so infer heading from route geometry:
// project the live position onto the trip's shape and read off the tangent.
function resolveHeading(
  vehicle: transit_realtime.IVehiclePosition,
  tripShapeMap: Map<string, string>,
  shapesMap: Map<string, Shape[]>,
): number | null {
  const pos = vehicle.position;
  if (!pos || (pos.latitude === 0 && pos.longitude === 0)) return null;
  const tripId = vehicle.trip?.tripId;
  const shapeId = tripId ? tripShapeMap.get(tripId) : undefined;
  const shapes = shapeId ? shapesMap.get(shapeId) : undefined;
  if (!shapes || shapes.length < 2) return null;
  return bearingAlongShape({ lat: pos.latitude, lon: pos.longitude }, preparePath(shapes));
}

function resolveRoute(
  vehicle: transit_realtime.IVehiclePosition,
  routeMap: Map<string, Route>,
  tripShapeMap: Map<string, string>,
  shapeMetaMap: Map<string, ShapeMeta>,
): Route | null {
  const tripId = vehicle.trip?.tripId;
  const shapeId = tripId ? tripShapeMap.get(tripId) : undefined;
  // Authoritative: a shape belongs to exactly one route (verified 1:1 in the
  // data), so the resolved shape's route_id is the vehicle's real GTFS route_id.
  const viaShape = shapeId ? shapeMetaMap.get(shapeId)?.route_id : undefined;
  // The GTFS-R feed's trip.routeId is only a real route_id for trams/trains; buses
  // send the route *number* (short_name), which is ambiguous and not a route_id —
  // so only trust the feed value when it is itself a known route_id.
  const feedRouteId = vehicle.trip?.routeId ?? undefined;
  const routeId = viaShape ?? (feedRouteId && routeMap.has(feedRouteId) ? feedRouteId : undefined);
  return routeId ? (routeMap.get(routeId) ?? null) : null;
}

type HeadingCacheEntry = {
  shapeId: string | undefined;
  lat: number | undefined;
  lon: number | undefined;
  heading: number | null;
};

export const Vehicles = React.memo(function Vehicles({
  map,
  routeMap,
  shapesMap,
  tripShapeMap,
  shapeMetaMap,
  vehicleMap,
  getVisibility,
  setSelected,
  variantKinds,
}: {
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripShapeMap: Map<string, string> | null;
  shapeMetaMap: Map<string, ShapeMeta> | null;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  getVisibility: (id: string) => boolean;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  variantKinds: Map<string, VariantKind>;
}) {
  const { networkModes, enabledModes } = React.useContext(MapContext);
  const headingCache = React.useRef(new Map<string, HeadingCacheEntry>());

  return (
    <>
      {Array.from(vehicleMap).map(([vehicleId, vehicle]) => {
        if (!map || !routeMap || !shapesMap || !tripShapeMap || !shapeMetaMap) return null;
        // Only render vehicles we can attribute to a real GTFS route — never a
        // fabricated route_id. Unmatched vehicles are almost always mid-resolution
        // (their trip_id is still being fetched → shape → route) and appear a
        // moment later; the rest are live trips absent from the static GTFS.
        const route = resolveRoute(vehicle, routeMap, tripShapeMap, shapeMetaMap);
        if (!route) return null;
        const shapeId = vehicle.trip?.tripId ? tripShapeMap.get(vehicle.trip.tripId) : undefined;
        const lat = vehicle.position?.latitude;
        const lon = vehicle.position?.longitude;
        const cached = headingCache.current.get(vehicleId);
        let heading: number | null;
        if (cached && cached.shapeId === shapeId && cached.lat === lat && cached.lon === lon) {
          heading = cached.heading;
        } else {
          heading = resolveHeading(vehicle, tripShapeMap, shapesMap);
          headingCache.current.set(vehicleId, { shapeId, lat, lon, heading });
        }
        const suffix = variantSuffix(shapeId ? variantKinds.get(shapeId) : undefined, route.route_type);
        const routeFeed = route.feed ?? String(route.route_type);
        if (!enabledModes.has(routeFeed)) return null;
        const networkColor = networkModes.has(routeFeed) ? MODE_COLORS.get(routeFeed) : undefined;
        return (
          <Marker
            key={vehicleId}
            heading={heading}
            networkColor={networkColor}
            suffix={suffix}
            onClick={() => {
              const tripId = vehicle.trip?.tripId;
              const sid = tripId ? tripShapeMap.get(tripId) : undefined;
              const shapes = sid ? shapesMap.get(sid) : undefined;
              const bounds = shapes ? shapeBounds(shapes) : null;
              setSelected({ vehicle });
              if (bounds) map.fitBounds(bounds, { padding: 80 });
            }}
            route={route}
            vehicle={vehicle}
            visible={getVisibility(route.route_id)}
          />
        );
      })}
    </>
  );
});

function Marker({
  onClick,
  route,
  vehicle,
  visible,
  heading,
  suffix,
  networkColor,
}: {
  onClick: () => void;
  route: Route;
  vehicle: transit_realtime.IVehiclePosition;
  visible: boolean;
  heading: number | null;
  suffix: string;
  networkColor?: string;
}) {
  const { map, showVehicleId, showVehicleLabel } = React.useContext(MapContext);
  const markersMap = React.useContext(MarkersMapContext);
  const markerRef = React.useRef<maplibregl.Marker | null>(null);
  const renderedSuffixRef = React.useRef<string | null>(null);
  const renderedDisplayRef = React.useRef<[boolean, boolean]>([false, false]);
  const onClickRef = React.useRef(onClick);
  React.useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  // Remove the MapLibre marker from the map when this component unmounts
  // (mode disabled, or vehicle dropped from feed).
  React.useEffect(() => {
    return () => {
      markerRef.current?.remove();
      markerRef.current = null;
    };
  }, []);

  const { route_id, route_long_name } = route;
  const { position, timestamp } = vehicle;
  const { latitude, longitude } = position || {};
  const vehicleId = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? route_id;
  const { polylineColor, textColor } = getRouteColors(route);
  const stale = Math.floor(Date.now() / 1000) - Number(timestamp ?? 0) > VEHICLES.staleSeconds;
  const effectiveColor = stale ? COLORS.stale : (networkColor ?? polylineColor);
  const effectiveTextColor = stale ? COLORS.staleText : networkColor ? COLORS.white : textColor;

  React.useEffect(() => {
    if (!map || !markersMap?.current || latitude === undefined || longitude === undefined) return;

    const zIndex = getZIndex(routeZOrder(route_id), stale ? ZIndexLayer.MARKER_STALE : ZIndexLayer.MARKER);

    if (latitude === 0 && longitude === 0) return; // null island

    let markerContent = markerRef.current?.getElement() as HTMLDivElement | null;
    const displayChanged =
      showVehicleId !== renderedDisplayRef.current[0] || showVehicleLabel !== renderedDisplayRef.current[1];
    if (!markerContent) {
      markerContent = document.createElement("div");
      markerContent.className = "vehicle-marker";
      markerContent.innerHTML = renderToStaticMarkup(
        <Icon route={route} size="md" suffix={suffix} vehicle={vehicle.vehicle} showVehicleId={showVehicleId} showVehicleLabel={showVehicleLabel} />,
      );
      markerContent.style.cursor = "pointer";
      if (route_long_name) markerContent.title = route_long_name;
      renderedSuffixRef.current = suffix;
      renderedDisplayRef.current = [showVehicleId, showVehicleLabel];
    } else if (suffix !== renderedSuffixRef.current || displayChanged) {
      // Suffix resolved after initial render, or display toggle changed — rebuild inner HTML.
      // renderMarkerColor and renderBearingArrow (called below) restore colors and the arrow.
      markerContent.innerHTML = renderToStaticMarkup(
        <Icon route={route} size="md" suffix={suffix} vehicle={vehicle.vehicle} showVehicleId={showVehicleId} showVehicleLabel={showVehicleLabel} />,
      );
      renderedSuffixRef.current = suffix;
      renderedDisplayRef.current = [showVehicleId, showVehicleLabel];
    }

    markerContent.style.visibility = visible ? "visible" : "hidden";
    markerContent.style.zIndex = String(zIndex);

    renderMarkerColor(markerContent, effectiveColor, effectiveTextColor);
    renderBearingArrow(markerContent, heading, effectiveColor);

    if (!markerRef.current) {
      markerRef.current = new maplibregl.Marker({ element: markerContent }).setLngLat([longitude, latitude]).addTo(map);
      markerContent.addEventListener("click", (e) => {
        e.stopPropagation();
        onClickRef.current();
      });
    } else {
      updateMarker(markerRef.current, markerContent, visible, zIndex, latitude, longitude);
    }

    markersMap.current.set(vehicleId, [markerRef.current]);
    // onClick is intentionally excluded — the click handler reads onClickRef, so a
    // new onClick identity each render must NOT re-run this effect (it would redo
    // ~400 marker DOM updates on every selection). Real changes come via the
    // vehicle's own data below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    effectiveColor,
    effectiveTextColor,
    heading,
    latitude,
    longitude,
    map,
    markersMap,
    showVehicleId,
    showVehicleLabel,
    suffix,
    timestamp,
    vehicleId,
    visible,
  ]);

  return null;
}

const updateMarker = (
  marker: maplibregl.Marker,
  markerContent: HTMLElement,
  visible: boolean,
  zIndex: number,
  endLat: number,
  endLng: number,
) => {
  markerContent.style.zIndex = String(zIndex);
  const prevVisible = markerContent.style.visibility === "visible";
  markerContent.style.visibility = visible ? "visible" : "hidden";

  if (!visible) return;
  if (!prevVisible) {
    marker.setLngLat([endLng, endLat]);
    return;
  }
  if (endLat === 0 && endLng === 0) return; // null island

  const startLL = marker.getLngLat();
  if (startLL.lat === endLat && startLL.lng === endLng) return; // no movement

  const startTime = performance.now();
  const startLat = startLL.lat;
  const startLng = startLL.lng;
  requestAnimationFrame((timestamp) => {
    stepAnimationPosition(marker, startTime, timestamp, startLat, startLng, endLat, endLng);
  });
};

function stepAnimationPosition(
  marker: maplibregl.Marker,
  startTime: number,
  timestamp: number,
  startLat: number,
  startLng: number,
  endLat: number,
  endLng: number,
) {
  const elapsed = timestamp - startTime;
  const progress = Math.min(elapsed / VEHICLES.animationMs, 1);
  const eased = easeInOutQuad(progress);

  const lat = startLat + (endLat - startLat) * eased;
  const lng = startLng + (endLng - startLng) * eased;
  marker.setLngLat([lng, lat]);

  if (progress < 1)
    requestAnimationFrame((next) => stepAnimationPosition(marker, startTime, next, startLat, startLng, endLat, endLng));
}

function easeInOutQuad(t: number) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

// ─── Marker color override ────────────────────────────────────────────────

function renderMarkerColor(markerContent: HTMLElement, bgColor: string, fgColor: string) {
  const iconEl = markerContent.firstElementChild as HTMLElement | null;
  if (!iconEl) return;
  iconEl.style.backgroundColor = bgColor;
  iconEl.style.color = fgColor;
}

// ─── Cardinal bearing arrow ────────────────────────────────────────────────

const ARROW_PAD = -0.1;
const ARROW_ROTATION: Record<Cardinal, number> = { N: 0, E: 90, S: 180, W: 270 };
const MARKER_BOX = iconBox();

const arrowSvg = (color: string, h: number) => {
  const r = h / 2;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-r} ${-r} ${h} ${h}">` +
    `<polygon points="0,${-r} ${-r},0 ${r},0" fill="${color}" /></svg>`
  );
};

function arrowOffset(cardinal: Cardinal): { x: number; y: number } {
  const { width, height } = MARKER_BOX;
  switch (cardinal) {
    case "N":
      return { x: 0, y: -(height / 2 + ARROW_PAD) };
    case "S":
      return { x: 0, y: height / 2 + ARROW_PAD };
    case "E":
      return { x: width / 2 + ARROW_PAD, y: 0 };
    case "W":
      return { x: -(width / 2 + ARROW_PAD), y: 0 };
  }
}

function renderBearingArrow(markerContent: HTMLElement, heading: number | null, color: string) {
  let el = markerContent.querySelector(".vehicle-bearing") as HTMLDivElement | null;
  if (heading === null) {
    el?.remove();
    return;
  }
  if (!el) {
    const h = MARKER_BOX.height;
    el = document.createElement("div");
    el.className = "vehicle-bearing";
    el.style.width = `${h}px`;
    el.style.height = `${h}px`;
    el.innerHTML = arrowSvg(color, h);
    const iconEl = (markerContent.firstElementChild as HTMLElement | null) ?? markerContent;
    iconEl.appendChild(el);
  }
  const polygon = el.querySelector("polygon");
  if (polygon) polygon.setAttribute("fill", color);

  const cardinal = toCardinal(heading);
  const { x, y } = arrowOffset(cardinal);
  el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  const svg = el.querySelector("svg");
  if (svg) svg.style.transform = `rotate(${ARROW_ROTATION[cardinal]}deg)`;
}
