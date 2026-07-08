import React from "react";
import { COLORS } from "./constants";
import { MapContext } from "./maps";
import { getRouteColors, getZIndex, RouteType, ZIndexLayer } from "./util";

// Below this zoom the network is too dense to show stops legibly.
const MIN_ZOOM = 15;
const DIAMETER = 1.2; // em
const BORDER = 0.25; // em outline

// Fill colour per stop mode — the extension point for other stop types.
const STOP_FILL: Partial<Record<RouteType, string>> = {
  [RouteType.TRAM]: COLORS.defaultTram,
};

function stopFill(): string {
  return STOP_FILL[RouteType.TRAM] ?? COLORS.defaultTram;
}

// A white dot outlined in `color`. When `label` is given the stop name floats to
// the right. The name is display-only — stop selection is by id, never by name.
// Anchored so the dot's centre sits on the coordinate, matching .vehicle-marker.
function buildStopContent(color: string, label: string | null): HTMLDivElement {
  const el = document.createElement("div");
  Object.assign(el.style, {
    position: "relative",
    width: `${DIAMETER}em`,
    height: `${DIAMETER}em`,
    borderRadius: "100%",
    background: COLORS.white,
    border: `${BORDER}em solid ${color}`,
    transform: "translateY(50%)",
  } satisfies Partial<CSSStyleDeclaration>);

  if (label) {
    const text = document.createElement("span");
    text.textContent = label;
    Object.assign(text.style, {
      position: "absolute",
      left: "100%",
      top: "100%",
      transform: "translateY(-50%)",
      color: "#333434",
      fontFamily: "var(--font-network-sans)",
      fontSize: "12px",
      fontWeight: "400",
    } satisfies Partial<CSSStyleDeclaration>);
    el.appendChild(text);
  }
  return el;
}

// Renders tram stops. With no selection: plain dots for the on-screen stops
// (zoom-gated). With a selection: exactly the stops for that selection, by
// stop_id — from the live run's pattern when a vehicle is selected, else the
// route's stops. Names are only ever rendered, never used to choose stops.
export function Stops() {
  const { map, stopMap, routeMap, selected } = React.useContext(MapContext);
  const markersRef = React.useRef<Map<string, google.maps.marker.AdvancedMarkerElement>>(new Map());

  const trip = selected.trip;
  const { vehicleId, startTime, startDate } = selected;
  const routeNumber = trip && routeMap ? routeMap.get(trip.route_id)?.route_short_name : undefined;
  const headsign = trip?.trip_headsign;

  // Identifies the current selection; when it changes, previously-fetched ids
  // no longer apply (so we don't show a stale selection's stops).
  const token = trip ? `${trip.trip_id}:${vehicleId ?? ""}:${startTime ?? ""}:${startDate ?? ""}` : null;

  const routeColor = React.useMemo(() => {
    const route = trip && routeMap ? routeMap.get(trip.route_id) : undefined;
    return route ? getRouteColors(route).polylineColor : stopFill();
  }, [trip, routeMap]);

  // Timetable stop_id → GTFS stop_id, parsed from each stop's stop_url. Used to
  // resolve the run pattern's (Timetable) stop_ids onto the GTFS stops the map
  // renders. Purely an id-to-id bridge.
  const ttToGtfs = React.useMemo(() => {
    const m = new Map<number, string>();
    stopMap?.forEach((s) => {
      const mm = /\/stop\/(\d+)\//.exec(String(s.stop_url ?? ""));
      if (mm) m.set(Number(mm[1]), s.stop_id);
    });
    return m;
  }, [stopMap]);

  // Fetch the authoritative GTFS stop_ids for the current selection.
  const [stored, setStored] = React.useState<{ token: string; ids: Set<string> } | null>(null);
  React.useEffect(() => {
    if (!token || !routeNumber) return;
    let cancelled = false;
    const load = async () => {
      try {
        // Live vehicle → the run's pattern stops (exact stop_ids, one direction).
        if (startTime && startDate) {
          const q = new URLSearchParams({
            route: routeNumber,
            headsign: headsign ?? "",
            start_date: startDate,
            start_time: startTime,
          });
          const { pattern } = await fetch(`/api/run-pattern?${q}`).then((r) => r.json());
          if (cancelled) return;
          if (pattern) {
            const ids = new Set<string>();
            for (const s of pattern.stops) {
              const g = ttToGtfs.get(s.stopId);
              if (g) ids.add(g);
            }
            setStored({ token, ids });
            return;
          }
        }
        // Otherwise → the route's stop_ids.
        const { directions } = await fetch(
          `/api/route-stops?route=${encodeURIComponent(routeNumber)}`,
        ).then((r) => r.json());
        if (cancelled) return;
        const ids = new Set<string>();
        for (const d of directions ?? []) for (const id of d.stopIds) ids.add(id);
        setStored({ token, ids });
      } catch {
        // leave prior state; token mismatch makes render fall back to dot mode
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [token, routeNumber, headsign, startTime, startDate, ttToGtfs]);

  // Only use the fetched ids if they belong to the current selection.
  const renderIds = stored && stored.token === token ? stored.ids : null;

  React.useEffect(() => {
    if (!map || !stopMap) return;
    const markers = markersRef.current;

    const clearAll = () => {
      markers.forEach((m) => (m.map = null));
      markers.clear();
    };
    const reconcile = (visible: Set<string>) => {
      markers.forEach((marker, id) => {
        if (!visible.has(id)) {
          marker.map = null;
          markers.delete(id);
        }
      });
    };
    const addMarker = (id: string, position: google.maps.LatLngLiteral, content: HTMLElement, title?: string) => {
      if (markers.has(id)) return;
      markers.set(
        id,
        new google.maps.marker.AdvancedMarkerElement({
          map,
          position,
          content,
          zIndex: getZIndex(0, ZIndexLayer.STOP),
          title,
        }),
      );
    };

    const render = () => {
      const zoom = map.getZoom() ?? 0;
      const bounds = map.getBounds();
      if (zoom < MIN_ZOOM || !bounds) {
        clearAll();
        return;
      }

      // Selection → exactly its stops (by id), named, in the route colour.
      if (renderIds) {
        const visible = new Set<string>();
        renderIds.forEach((id) => {
          const stop = stopMap.get(id);
          if (!stop || stop.stop_lat == null || stop.stop_lon == null) return;
          visible.add(id);
          addMarker(
            id,
            { lat: stop.stop_lat, lng: stop.stop_lon },
            buildStopContent(routeColor, stop.stop_name || ""),
            stop.stop_name,
          );
        });
        reconcile(visible);
        return;
      }

      // No selection → plain dots for the on-screen stops, zoom-gated.
      const visible = new Set<string>();
      stopMap.forEach((stop, id) => {
        if (stop.stop_lat == null || stop.stop_lon == null) return;
        if (stop.location_type === 1) return; // skip parent stations
        const position = { lat: stop.stop_lat, lng: stop.stop_lon };
        if (!bounds.contains(position)) return;
        visible.add(id);
        addMarker(id, position, buildStopContent(stopFill(), null), stop.stop_name);
      });
      reconcile(visible);
    };

    render();
    const listener = map.addListener("idle", render);
    return () => {
      listener.remove();
      clearAll();
    };
  }, [map, stopMap, renderIds, routeColor]);

  return null;
}
