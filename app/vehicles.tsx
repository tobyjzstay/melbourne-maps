import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Trip } from "@/types/trips";
import { VehiclePosition } from "@/types/vehiclepositions";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COLORS, STROKE, VEHICLES } from "./constants";
import { iconBox, RouteIcon } from "./icon";
import { bearingAlongShape, Cardinal, toCardinal } from "./lib/geo";
import { routeNumber } from "./lib/routes";
import { variantSuffix, VariantKind } from "./lib/variants";
import { MapContext, MarkersMapContext, Selected } from "./maps";
import { getRouteColors, getZIndex, RouteType, ZIndexLayer } from "./util";

// The GTFS-R feed carries no bearing, so infer heading from route geometry:
// project the live position onto the trip's shape and read off the tangent.
function resolveHeading(
  vehicle: VehiclePosition,
  tripMap: Map<string, Trip>,
  shapesMap: Map<string, Shape[]>,
): number | null {
  const pos = vehicle.position;
  if (!pos || (pos.latitude === 0 && pos.longitude === 0)) return null;
  const tripId = vehicle.trip?.trip_id;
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
  vehicle: VehiclePosition,
  routeMap: Map<string, Route>,
  tripMap: Map<string, Trip>,
): Route | null {
  const tripId = vehicle.trip?.trip_id;
  const viaTrip = tripId ? tripMap.get(tripId)?.route_id : undefined;
  const routeId = viaTrip ?? vehicle.trip?.route_id;
  return routeId ? (routeMap.get(routeId) ?? null) : null;
}

// The realtime feed sometimes carries trams whose route isn't in our GTFS route
// map (an id mismatch, or a route missing from the static feed — e.g. 30). We
// still render those with a neutral fallback, and warn once per route so the
// gaps are visible in the console.
const warnedRoutes = new Set<string>();

function warnUnknownRoute(vehicle: VehiclePosition) {
  const key = vehicle.trip?.route_id ?? `vehicle:${vehicle.vehicle?.id ?? ""}`;
  if (warnedRoutes.has(key)) return;
  warnedRoutes.add(key);
  console.warn("[vehicles] live tram with no matching GTFS route — rendering with fallback.", {
    route_id: vehicle.trip?.route_id ?? null,
    route_number: routeNumber(vehicle.trip?.route_id),
    trip_id: vehicle.trip?.trip_id ?? null,
    vehicle: vehicle.vehicle?.id ?? null,
  });
}

function fallbackRoute(vehicle: VehiclePosition): Route {
  return {
    route_id: vehicle.trip?.route_id ?? `unknown:${vehicle.vehicle?.id ?? ""}`,
    route_short_name: routeNumber(vehicle.trip?.route_id),
    route_type: RouteType.TRAM,
    route_color: COLORS.unknownRoute, // neutral grey for unknown routes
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
  map: google.maps.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  vehicleMap: Map<string, VehiclePosition>;
  getVisibility: (id: string) => boolean;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
  variantKinds: Map<string, VariantKind>;
}) {
  return (
    <>
      {Array.from(vehicleMap).map(([vehicleId, vehicle]) => {
        if (!map || !routeMap || !shapesMap || !tripMap) return null;
        // Render every positioned vehicle, even with no matching route.
        const matched = resolveRoute(vehicle, routeMap, tripMap);
        if (!matched && vehicle.position) warnUnknownRoute(vehicle);
        const route = matched ?? fallbackRoute(vehicle);
        const { polylineColor } = getRouteColors(route);
        const heading = resolveHeading(vehicle, tripMap, shapesMap);
        const shapeId = vehicle.trip?.trip_id ? tripMap.get(vehicle.trip.trip_id)?.shape_id : undefined;
        const suffix = variantSuffix(shapeId ? variantKinds.get(shapeId) : undefined);
        return (
          <Marker
            key={vehicleId}
            heading={heading}
            suffix={suffix}
            onClick={() => {
              const tripId = vehicle.trip?.trip_id;
              if (!tripId) return;
              const trip = tripMap.get(tripId);
              const shapeId = trip?.shape_id;
              const shapes = shapeId ? shapesMap.get(shapeId) : undefined;
              if (!trip || !shapes) return;

              const path = shapes
                .slice()
                .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
                .map((shape) => ({
                  lat: shape.shape_pt_lat,
                  lng: shape.shape_pt_lon,
                }));
              const bounds = new google.maps.LatLngBounds();
              path.forEach((point) => bounds.extend(point));

              const zIndex = getZIndex(0, ZIndexLayer.POLYLINE_SELECTED);
              const fill = new google.maps.Polyline({
                map,
                path,
                strokeColor: polylineColor,
                strokeWeight: STROKE.selected,
                zIndex,
              });
              setSelected((prev) => {
                prev.polylines.forEach((polyline) => polyline.setMap(null));
                return {
                  polylines: [fill],
                  trip,
                  vehicleId: vehicle.vehicle?.id ?? null,
                  startTime: vehicle.trip?.start_time ?? null,
                  startDate: vehicle.trip?.start_date ?? null,
                };
              });
              map.fitBounds(bounds);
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
}: {
  onClick: () => void;
  route: Route;
  vehicle: VehiclePosition;
  visible: boolean;
  heading: number | null;
  suffix: string;
}) {
  const { map } = React.useContext(MapContext);
  const markersMap = React.useContext(MarkersMapContext);
  const markerRef = React.useRef<google.maps.marker.AdvancedMarkerElement | null>(null);
  // gmp-click is attached once when the marker is created; route through a ref
  // so it always calls the latest handler (otherwise old markers keep a stale
  // onClick — e.g. one captured before vehicleId was added to the selection).
  const onClickRef = React.useRef(onClick);
  React.useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  const { route_id, route_long_name } = route;
  const { position, timestamp } = vehicle;
  const { latitude, longitude } = position || {};
  const vehicleId = vehicle.vehicle?.id ?? vehicle.trip?.trip_id ?? route_id;
  const { polylineColor } = getRouteColors(route);

  React.useEffect(() => {
    if (!map || !markersMap?.current || latitude === undefined || longitude === undefined) return;

    // Computed here (not during render) — Date.now() is impure.
    const stale = Math.floor(Date.now() / 1000) - timestamp > VEHICLES.staleSeconds;
    const zIndex = getZIndex(parseInt(vehicleId) || 0, stale ? ZIndexLayer.MARKER_STALE : ZIndexLayer.MARKER);

    const newPosition: google.maps.LatLngLiteral = {
      lat: latitude,
      lng: longitude,
    };
    if (newPosition.lat === 0 && newPosition.lng === 0) return; // null island

    let markerContent = markerRef.current?.content as HTMLDivElement | null;
    if (!markerContent) {
      markerContent = document.createElement("div");
      markerContent.className = "vehicle-marker";
      markerContent.innerHTML = renderToStaticMarkup(<RouteIcon route={route} size="md" suffix={suffix} />);
    }

    markerContent.style.visibility = visible ? "visible" : "hidden";
    markerContent.style.filter = stale ? "grayscale(100%)" : "none";

    // Heading is inferred from route geometry (feed has none) and shown as a
    // cardinal arrow. Discrete, so we set it instantly rather than animating.
    renderBearingArrow(markerContent, heading, polylineColor);

    if (!markerRef.current) {
      markerRef.current = new google.maps.marker.AdvancedMarkerElement({
        content: markerContent,
        map,
        position: newPosition,
        title: route_long_name,
        zIndex,
      });
      markerRef.current.addListener("gmp-click", () => onClickRef.current());
    } else {
      updateMarker(map, markerRef.current, visible, stale, zIndex, newPosition);
    }

    markersMap.current.set(vehicleId, [markerRef.current]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heading, latitude, longitude, map, markersMap, onClick, timestamp, vehicleId, visible]);

  return null;
}

const updateMarker = (
  map: google.maps.Map,
  marker: google.maps.marker.AdvancedMarkerElement,
  visible: boolean,
  stale: boolean,
  zIndex: number,
  endPosition: google.maps.LatLngLiteral,
) => {
  const markerContent = marker.content as HTMLElement;
  marker.zIndex = zIndex;
  const prevVisible = markerContent.style.visibility === "visible";
  markerContent.style.filter = stale ? "grayscale(100%)" : "none";
  markerContent.style.visibility = visible ? "visible" : "hidden";

  if (!visible) return;
  if (!prevVisible) {
    marker.position = endPosition;
    return;
  }
  if (endPosition.lat === 0 && endPosition.lng === 0) return; // null island

  const startPosition = marker.position as google.maps.LatLngLiteral;
  if (startPosition.lat === endPosition.lat && startPosition.lng === endPosition.lng) return; // no movement

  const startTime = performance.now();
  requestAnimationFrame((timestamp) => {
    stepAnimationPosition(marker, startTime, timestamp, startPosition, endPosition);
  });
};

function stepAnimationPosition(
  marker: google.maps.marker.AdvancedMarkerElement,
  startTime: number,
  timestamp: number,
  startPosition: google.maps.LatLngLiteral,
  endPosition: google.maps.LatLngLiteral,
) {
  const elapsed = timestamp - startTime;
  const progress = Math.min(elapsed / VEHICLES.animationMs, 1);
  const eased = easeInOutQuad(progress);

  const lat = startPosition.lat + (endPosition.lat - startPosition.lat) * eased;
  const lng = startPosition.lng + (endPosition.lng - startPosition.lng) * eased;
  marker.position = { lat, lng };

  if (progress < 1)
    requestAnimationFrame((next) => stepAnimationPosition(marker, startTime, next, startPosition, endPosition));
}

function easeInOutQuad(t: number) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

// ─── Cardinal bearing arrow ────────────────────────────────────────────────
// A right-isosceles (45-45-90) triangle whose right-angle vertex points in the
// tram's cardinal heading, sitting just outside the icon box on the matching
// edge, filled with the route's colour.

// Uniform gap (px) between the box edge and the arrow's back, all directions.
const ARROW_PAD = -0.1;

// Default triangle points up (N); rotate about the hypotenuse midpoint.
const ARROW_ROTATION: Record<Cardinal, number> = { N: 0, E: 90, S: 180, W: 270 };

// Icon box the marker actually renders (RouteIcon size="md").
const MARKER_BOX = iconBox("md");

// Right-isosceles (45-45-90) triangle sized to the icon: the hypotenuse spans
// the icon height `h`, the right-angle vertex is the point at depth h/2, and
// the hypotenuse midpoint sits at the SVG origin. That midpoint is the rotation
// pivot, so the flat back stays flush to the icon edge in every direction. All
// three vertices lie on a radius-h/2 circle, so an h×h viewBox contains every
// rotation.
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
    // Anchor to the icon element itself, not .vehicle-marker: the icon carries
    // an mr-2 margin, so the marker's 50% centre is offset from the coloured
    // box. top/left:50% relative to the icon's (padding) box is its true centre
    // — and since the background fills that box, this holds for night routes
    // (which add left padding) too.
    const iconEl = (markerContent.firstElementChild as HTMLElement | null) ?? markerContent;
    iconEl.appendChild(el);
  }
  const cardinal = toCardinal(heading);
  const { x, y } = arrowOffset(cardinal);
  el.style.transform = `translate(-50%, -50%) translate(${x}px, ${y}px)`;
  const svg = el.querySelector("svg");
  if (svg) svg.style.transform = `rotate(${ARROW_ROTATION[cardinal]}deg)`;
}
