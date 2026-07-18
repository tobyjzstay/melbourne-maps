import { RouteId } from "@/generated/route-ids";
import { Route } from "@/types/gtfs/route";
import { Shape } from "@/types/gtfs/shape";
import { Trip } from "@/types/gtfs/trip";
import { transit_realtime } from "gtfs-realtime-bindings";
import maplibregl from "maplibre-gl";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COLORS, VEHICLES } from "./constants";
import { bearingAlongShape, Cardinal, toCardinal } from "./lib/geo";
import { MODES } from "./lib/modes";
import { routeNumber } from "./lib/routes";
import { VariantKind, variantSuffix } from "./lib/variants";
import { MapContext, MarkersMapContext, Selected } from "./maps";
import { Icon, iconBox } from "./route-icon";
import { getRouteColors, getZIndex, RouteType, shapeBounds, ZIndexLayer } from "./util";

const MODE_COLORS: Map<string, string> = new Map(MODES.map((m) => [m.feed, m.color]));

// The GTFS-R feed carries no bearing, so infer heading from route geometry:
// project the live position onto the trip's shape and read off the tangent.
function resolveHeading(
  vehicle: transit_realtime.IVehiclePosition,
  tripMap: Map<string, Trip>,
  shapesMap: Map<string, Shape[]>,
): number | null {
  const pos = vehicle.position;
  if (!pos || (pos.latitude === 0 && pos.longitude === 0)) return null;
  const tripId = vehicle.trip?.tripId;
  const shapeId = tripId ? tripMap.get(tripId)?.shape_id : undefined;
  const shapes = shapeId ? shapesMap.get(shapeId) : undefined;
  if (!shapes || shapes.length < 2) return null;
  const path = shapes
    .slice()
    .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
    .map((s) => ({ lat: s.shape_pt_lat, lon: s.shape_pt_lon }));
  return bearingAlongShape({ lat: pos.latitude, lon: pos.longitude }, path);
}

function resolveRoute(
  vehicle: transit_realtime.IVehiclePosition,
  routeMap: Map<string, Route>,
  tripMap: Map<string, Trip>,
): Route | null {
  const tripId = vehicle.trip?.tripId;
  const viaTrip = tripId ? tripMap.get(tripId)?.route_id : undefined;
  const routeId = viaTrip ?? vehicle.trip?.routeId;
  return routeId ? (routeMap.get(routeId) ?? null) : null;
}

const warnedRoutes = new Set<string>();

function warnUnknownRoute(vehicle: transit_realtime.IVehiclePosition) {
  const key = vehicle.trip?.routeId ?? `vehicle:${vehicle.vehicle?.id ?? ""}`;
  if (warnedRoutes.has(key)) return;
  warnedRoutes.add(key);
  console.warn("[vehicles] live vehicle with no matching GTFS route — rendering with fallback.", {
    route_id: vehicle.trip?.routeId ?? null,
    trip_id: vehicle.trip?.tripId ?? null,
    vehicle: vehicle.vehicle?.id ?? null,
  });
}

function fallbackRoute(vehicle: transit_realtime.IVehiclePosition, routeMap: Map<string, Route>): Route {
  const routeId = vehicle.trip?.routeId ?? `unknown:${vehicle.vehicle?.id ?? ""}`;
  // Try direct routeMap lookup in case tripMap missed it (different ID format).
  const known = routeMap.get(routeId);
  return {
    route_id: routeId as RouteId,
    route_short_name: known?.route_short_name ?? routeNumber(vehicle.trip?.routeId ?? undefined),
    route_type: known?.route_type ?? RouteType.Bus,
    route_color: COLORS.unknownRoute,
    route_text_color: COLORS.white,
  };
}

export function Vehicles({
  map,
  routeMap,
  shapesMap,
  tripMap,
  vehicleMap,
  getVisibility,
  setSelected,
  variantKinds,
}: {
  map: maplibregl.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  getVisibility: (id: string) => boolean;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  variantKinds: Map<string, VariantKind>;
}) {
  const { networkModes, enabledModes } = React.useContext(MapContext);

  return (
    <>
      {Array.from(vehicleMap).map(([vehicleId, vehicle]) => {
        if (!map || !routeMap || !shapesMap || !tripMap) return null;
        const matched = resolveRoute(vehicle, routeMap, tripMap);
        if (!matched && vehicle.position) warnUnknownRoute(vehicle);
        const route = matched ?? fallbackRoute(vehicle, routeMap);
        const heading = resolveHeading(vehicle, tripMap, shapesMap);
        const shapeId = vehicle.trip?.tripId ? tripMap.get(vehicle.trip.tripId)?.shape_id : undefined;
        const suffix = variantSuffix(shapeId ? variantKinds.get(shapeId) : undefined, route.route_type);
        if (!enabledModes.has(String(route.route_type))) return null;
        const networkColor = networkModes.has(String(route.route_type))
          ? MODE_COLORS.get(String(route.route_type))
          : undefined;
        return (
          <Marker
            key={vehicleId}
            heading={heading}
            networkColor={networkColor}
            suffix={suffix}
            onClick={() => {
              const tripId = vehicle.trip?.tripId;
              if (!tripId) return;
              const trip = tripMap.get(tripId);
              if (!trip) return;
              const sid = trip.shape_id;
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
}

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
  const { map } = React.useContext(MapContext);
  const markersMap = React.useContext(MarkersMapContext);
  const markerRef = React.useRef<maplibregl.Marker | null>(null);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { route_id, route_long_name } = route;
  const { position, timestamp } = vehicle;
  const { latitude, longitude } = position || {};
  const vehicleId = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? route_id;
  const { polylineColor, textColor } = getRouteColors(route);
  const effectiveColor = networkColor ?? polylineColor;
  const effectiveTextColor = networkColor ? COLORS.white : textColor;

  React.useEffect(() => {
    if (!map || !markersMap?.current || latitude === undefined || longitude === undefined) return;

    const stale = Math.floor(Date.now() / 1000) - Number(timestamp ?? 0) > VEHICLES.staleSeconds;
    const zIndex = getZIndex(parseInt(vehicleId) || 0, stale ? ZIndexLayer.MARKER_STALE : ZIndexLayer.MARKER);

    if (latitude === 0 && longitude === 0) return; // null island

    let markerContent = markerRef.current?.getElement() as HTMLDivElement | null;
    if (!markerContent) {
      markerContent = document.createElement("div");
      markerContent.className = "vehicle-marker";
      markerContent.innerHTML = renderToStaticMarkup(
        <Icon route={route} size="md" suffix={suffix} vehicle={vehicle.vehicle} />,
      );
      markerContent.style.cursor = "pointer";
      if (route_long_name) markerContent.title = route_long_name;
    }

    markerContent.style.visibility = visible ? "visible" : "hidden";
    markerContent.style.filter = stale ? "grayscale(100%)" : "none";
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
      updateMarker(markerRef.current, markerContent, visible, stale, zIndex, latitude, longitude);
    }

    markersMap.current.set(vehicleId, [markerRef.current]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [effectiveColor, effectiveTextColor, heading, latitude, longitude, map, markersMap, onClick, timestamp, vehicleId, visible]);

  return null;
}

const updateMarker = (
  marker: maplibregl.Marker,
  markerContent: HTMLElement,
  visible: boolean,
  stale: boolean,
  zIndex: number,
  endLat: number,
  endLng: number,
) => {
  markerContent.style.zIndex = String(zIndex);
  const prevVisible = markerContent.style.visibility === "visible";
  markerContent.style.filter = stale ? "grayscale(100%)" : "none";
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
