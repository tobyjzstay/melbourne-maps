import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import tram from "./components/icons/tram";

const Z_INDEX_BUFFER = 10000;

export enum RouteType {
  TRAM = 0,
}

export enum ZIndexLayer {
  POLYLINE,
  POLYLINE_SELECTED,
  STOP,
  MARKER_STALE,
  MARKER,
}

// Yarra Trams brand green, used when a route has no GTFS colour.
const DEFAULT_TRAM_COLOR = "78BE20";

export function getRouteColors(route: Route) {
  const color = `#${route.route_color || DEFAULT_TRAM_COLOR}`;
  const textColor = `#${route.route_text_color || "ffffff"}`;
  return {
    backgroundColor: color,
    polylineColor: color,
    strokeColor: "#ffffff",
    textColor,
    typeColor: `#${DEFAULT_TRAM_COLOR}`,
  };
}

export function getRouteTypeSvg(route_type: RouteType): string {
  switch (route_type) {
    case RouteType.TRAM:
      return tram;
    default:
      return tram;
  }
}

export async function getRouteMap() {
  const response = await fetch("/api/routes");
  if (!response.ok) return null;
  try {
    const routes: Route[] = await response.json();
    const routeMap = new Map<Route["route_id"], Route>();
    for (const route of routes) routeMap.set(route.route_id, route);
    return routeMap;
  } catch (error) {
    console.error("Unable to parse routes.", error);
    return null;
  }
}

export async function getShapeMap() {
  const response = await fetch("/api/shapes");
  if (!response.ok) return null;
  try {
    const shapes: Shape[] = await response.json();
    const shapeMap = new Map<Shape["shape_id"], Shape[]>();
    for (const shape of shapes) {
      const { shape_id } = shape;
      if (!shapeMap.has(shape_id)) shapeMap.set(shape_id, []);
      shapeMap.get(shape_id)!.push(shape);
    }
    return shapeMap;
  } catch (error) {
    console.error("Unable to parse shapes.", error);
    return null;
  }
}

export async function getTripMap() {
  const response = await fetch("/api/trips");
  if (!response.ok) return null;
  try {
    const trips: Trip[] = await response.json();
    const tripMap = new Map<Trip["trip_id"], Trip>();
    for (const trip of trips) tripMap.set(trip.trip_id, trip);
    return tripMap;
  } catch (error) {
    console.error("Unable to parse trips.", error);
    return null;
  }
}

export async function getStopMap() {
  const response = await fetch("/api/stops");
  if (!response.ok) return null;
  try {
    const stops: Stop[] = await response.json();
    const stopMap = new Map<Stop["stop_id"], Stop>();
    for (const stop of stops) stopMap.set(stop.stop_id, stop);
    return stopMap;
  } catch (error) {
    console.error("Unable to parse stops.", error);
    return null;
  }
}

export function getZIndex(id: number, layer: ZIndexLayer) {
  return Z_INDEX_BUFFER * (layer + 1) - id;
}

export function getKey(urlString: string) {
  const url = new URL(urlString);
  const pathParts = url.pathname.split("/").filter(Boolean);
  return pathParts[pathParts.length - 1];
}

export function getTimestamp() {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `[${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(
    now.getDate(),
  )} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}]`;
}
