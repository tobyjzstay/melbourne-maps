import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Trip } from "@/types/trips";
import { VehiclePosition } from "@/types/vehiclepositions";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouteIcon } from "./icon";
import { MapContext, MarkersMapContext, Selected } from "./maps";
import { getRouteColors, getZIndex, RouteType, ZIndexLayer } from "./util";

const MARKER_ANIMATION_DURATION = 1000;
const STALE_DURATION = 90; // tram feed refreshes ~every 60s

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

function routeNumberFromId(routeId?: string): string {
  if (!routeId) return "?";
  const segment = routeId.split(":").filter(Boolean).pop() ?? "";
  return (segment.split("-").pop() || "?").toUpperCase();
}

function warnUnknownRoute(vehicle: VehiclePosition) {
  const key = vehicle.trip?.route_id ?? `vehicle:${vehicle.vehicle?.id ?? ""}`;
  if (warnedRoutes.has(key)) return;
  warnedRoutes.add(key);
  console.warn(
    "[vehicles] live tram with no matching GTFS route — rendering with fallback.",
    {
      route_id: vehicle.trip?.route_id ?? null,
      route_number: routeNumberFromId(vehicle.trip?.route_id),
      trip_id: vehicle.trip?.trip_id ?? null,
      vehicle: vehicle.vehicle?.id ?? null,
    },
  );
}

function fallbackRoute(vehicle: VehiclePosition): Route {
  return {
    route_id: vehicle.trip?.route_id ?? `unknown:${vehicle.vehicle?.id ?? ""}`,
    route_short_name: routeNumberFromId(vehicle.trip?.route_id),
    route_type: RouteType.TRAM,
    route_color: "9e9e9e", // neutral grey for unknown routes
    route_text_color: "ffffff",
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
}: {
  map: google.maps.Map | null;
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  tripMap: Map<string, Trip> | null;
  vehicleMap: Map<string, VehiclePosition>;
  getVisibility: (id: string) => boolean;
  setSelected: React.Dispatch<React.SetStateAction<Selected>>;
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
        return (
          <Marker
            key={vehicleId}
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
                strokeWeight: 6,
                zIndex,
              });
              setSelected((prev) => {
                prev.polylines.forEach((polyline) => polyline.setMap(null));
                return { polylines: [fill], trip, vehicleId: vehicle.vehicle?.id ?? null };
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
}: {
  onClick: () => void;
  route: Route;
  vehicle: VehiclePosition;
  visible: boolean;
}) {
  const { map } = React.useContext(MapContext);
  const markersMap = React.useContext(MarkersMapContext);
  const markerRef =
    React.useRef<google.maps.marker.AdvancedMarkerElement | null>(null);
  // gmp-click is attached once when the marker is created; route through a ref
  // so it always calls the latest handler (otherwise old markers keep a stale
  // onClick — e.g. one captured before vehicleId was added to the selection).
  const onClickRef = React.useRef(onClick);
  React.useEffect(() => {
    onClickRef.current = onClick;
  }, [onClick]);

  const { route_id, route_long_name } = route;
  const { position, timestamp } = vehicle;
  const { latitude, longitude, bearing } = position || {};
  const vehicleId = vehicle.vehicle?.id ?? vehicle.trip?.trip_id ?? route_id;
  const { polylineColor } = getRouteColors(route);

  React.useEffect(() => {
    if (
      !map ||
      !markersMap?.current ||
      latitude === undefined ||
      longitude === undefined
    )
      return;

    // Computed here (not during render) — Date.now() is impure.
    const stale = Math.floor(Date.now() / 1000) - timestamp > STALE_DURATION;
    const zIndex = getZIndex(
      parseInt(vehicleId) || 0,
      stale ? ZIndexLayer.MARKER_STALE : ZIndexLayer.MARKER,
    );

    const newPosition: google.maps.LatLngLiteral = {
      lat: latitude,
      lng: longitude,
    };
    if (newPosition.lat === 0 && newPosition.lng === 0) return; // null island

    let markerContent = markerRef.current?.content as HTMLDivElement | null;
    if (!markerContent) {
      markerContent = document.createElement("div");
      markerContent.className = "vehicle-marker";
      markerContent.innerHTML = renderToStaticMarkup(
        <RouteIcon route={route} size="md" />,
      );
    }

    markerContent.style.visibility = visible ? "visible" : "hidden";
    markerContent.style.opacity = stale ? "0.5" : "1";

    // if (bearing !== undefined) {
    //   let bearingElement = markerContent.querySelector(
    //     ".vehicle-bearing",
    //   ) as HTMLDivElement | null;
    //   if (!bearingElement) {
    //     bearingElement = document.createElement("div");
    //     bearingElement.className = "vehicle-bearing";
    //     bearingElement.style.zIndex = `${zIndex + 2}`;
    //     bearingElement.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-11 -9 22 15">
    //       <path d="M 0 -2 L 0 -2 L -7 5 L -10 2 L 0 -8 L 10 2 L 7 5 Z" fill="${polylineColor}"/>
    //     </svg>`;

    //     const bearingRad = (bearing * Math.PI) / 180;
    //     const offsetX = 24 * Math.sin(bearingRad);
    //     const offsetY = -24 * Math.cos(bearingRad);
    //     bearingElement.style.transform = `translate(-50%, -50%) translate(${offsetX}px, ${offsetY}px)`;
    //     const svg = bearingElement.querySelector("svg")!;
    //     svg.style.transform = `rotate(${bearing}deg)`;
    //     markerContent.appendChild(bearingElement);
    //   }
    // }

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
      updateMarker(map, markerRef.current, visible, stale, zIndex, newPosition, bearing);
    }

    markersMap.current.set(vehicleId, [markerRef.current]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bearing, latitude, longitude, map, markersMap, onClick, timestamp, vehicleId, visible]);

  return null;
}

const updateMarker = (
  map: google.maps.Map,
  marker: google.maps.marker.AdvancedMarkerElement,
  visible: boolean,
  stale: boolean,
  zIndex: number,
  endPosition: google.maps.LatLngLiteral,
  endBearing?: number,
) => {
  const markerContent = marker.content as HTMLElement;
  marker.zIndex = zIndex;
  const prevVisible = markerContent.style.visibility === "visible";
  markerContent.style.opacity = stale ? "0.5" : "1";
  markerContent.style.visibility = visible ? "visible" : "hidden";

  if (!visible) return;
  if (!prevVisible) {
    marker.position = endPosition;
    return;
  }
  if (endPosition.lat === 0 && endPosition.lng === 0) return; // null island

  const startPosition = marker.position as google.maps.LatLngLiteral;
  if (
    startPosition.lat === endPosition.lat &&
    startPosition.lng === endPosition.lng
  )
    return; // no movement

  const startTime = performance.now();
  let startBearing: number | undefined;
  if (endBearing !== undefined) {
    const svg = (marker.content as HTMLElement)
      .querySelector(".vehicle-bearing")
      ?.querySelector("svg");
    const match = svg?.style.transform.match(/rotate\((-?\d+\.?\d*)deg\)/);
    startBearing = match ? parseFloat(match[1]) : undefined;
  }

  requestAnimationFrame((timestamp) => {
    stepAnimationPosition(
      marker,
      startTime,
      timestamp,
      startPosition,
      endPosition,
      startBearing,
      endBearing,
    );
  });
};

function stepAnimationPosition(
  marker: google.maps.marker.AdvancedMarkerElement,
  startTime: number,
  timestamp: number,
  startPosition: google.maps.LatLngLiteral,
  endPosition: google.maps.LatLngLiteral,
  startBearing?: number,
  endBearing?: number,
) {
  const elapsed = timestamp - startTime;
  const progress = Math.min(elapsed / MARKER_ANIMATION_DURATION, 1);
  const eased = easeInOutQuad(progress);

  const lat = startPosition.lat + (endPosition.lat - startPosition.lat) * eased;
  const lng = startPosition.lng + (endPosition.lng - startPosition.lng) * eased;
  marker.position = { lat, lng };

  if (startBearing !== undefined && endBearing !== undefined) {
    const delta = ((endBearing - startBearing + 540) % 360) - 180;
    const newBearing = startBearing + delta * eased;
    const bearingElement = (marker.content as HTMLElement).querySelector(
      ".vehicle-bearing",
    ) as HTMLDivElement | null;
    const svg = bearingElement?.querySelector("svg");
    if (bearingElement && svg) {
      const bearingRad = (newBearing * Math.PI) / 180;
      const offsetX = 24 * Math.sin(bearingRad);
      const offsetY = -24 * Math.cos(bearingRad);
      bearingElement.style.transform = `translate(-50%, -50%) translate(${offsetX}px, ${offsetY}px)`;
      svg.style.transform = `rotate(${newBearing}deg)`;
    }
  }

  if (progress < 1)
    requestAnimationFrame((next) =>
      stepAnimationPosition(
        marker,
        startTime,
        next,
        startPosition,
        endPosition,
        startBearing,
        endBearing,
      ),
    );
}

function easeInOutQuad(t: number) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}
