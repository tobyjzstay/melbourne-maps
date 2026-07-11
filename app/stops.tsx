import maplibregl from "maplibre-gl";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { COLORS } from "./constants";
import { MODES, TRAM_FEED } from "./lib/modes";
import { MapContext } from "./maps";
import { Stop } from "./stop";
import { buildTimetableToGtfs, getRouteColors, getZIndex, ZIndexLayer } from "./util";

// Below this zoom the network is too dense to show stops at all.
const MIN_ZOOM = 15;
// Above this zoom, selected-route stops gain a name label.
const LABEL_ZOOM = 17;

// feed folder → marker fill colour, matching the mode palette.
const FEED_COLORS = new Map<string, string>([
  [TRAM_FEED, COLORS.defaultTram],
  ...MODES.map((m): [string, string] => [m.feed, m.color]),
]);

function stopFill(stop: { feed?: string }): string {
  return FEED_COLORS.get(stop.feed ?? "") ?? COLORS.defaultTram;
}

function buildStopContent(color: string, label: string | null): HTMLDivElement {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(<Stop color={color} label={label ?? undefined} />);
  return el;
}

export function Stops() {
  const { map, stopMap, stopIdsByShape, routeMap, selected } = React.useContext(MapContext);
  const markersRef = React.useRef<Map<string, maplibregl.Marker>>(new Map());

  const trip = selected.trip;
  const { vehicleId, startTime, startDate } = selected;
  const routeNumber = trip && routeMap ? routeMap.get(trip.route_id)?.route_short_name : undefined;
  const headsign = trip?.trip_headsign;

  const token = trip ? `${trip.trip_id}:${vehicleId ?? ""}:${startTime ?? ""}:${startDate ?? ""}` : null;

  const routeColor = React.useMemo(() => {
    const route = trip && routeMap ? routeMap.get(trip.route_id) : undefined;
    return route ? getRouteColors(route).polylineColor : null;
  }, [trip, routeMap]);

  const ttToGtfs = React.useMemo(() => buildTimetableToGtfs(stopMap), [stopMap]);

  const [stored, setStored] = React.useState<{ token: string; ids: Set<string> } | null>(null);
  React.useEffect(() => {
    if (!token || !routeNumber || !trip) return;
    let cancelled = false;
    const load = async () => {
      try {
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
        const ordered = trip.shape_id ? (stopIdsByShape?.get(trip.shape_id) ?? []) : [];
        setStored({ token, ids: new Set(ordered) });
      } catch {
        // leave prior state; token mismatch makes render fall back to dot mode
      }
    };
    load();
    return () => { cancelled = true; };
  }, [token, routeNumber, headsign, startTime, startDate, ttToGtfs, trip, stopIdsByShape]);

  const renderIds = stored && stored.token === token ? stored.ids : null;

  React.useEffect(() => {
    if (!map || !stopMap) return;
    const markers = markersRef.current;

    const clearAll = () => {
      markers.forEach((m) => m.remove());
      markers.clear();
    };
    const reconcile = (visible: Set<string>) => {
      markers.forEach((marker, id) => {
        if (!visible.has(id)) {
          marker.remove();
          markers.delete(id);
        }
      });
    };
    const addMarker = (
      id: string,
      position: { lat: number; lng: number },
      content: HTMLElement,
      title?: string,
    ) => {
      if (markers.has(id)) return;
      content.style.zIndex = String(getZIndex(0, ZIndexLayer.STOP));
      if (title) content.title = title;
      const marker = new maplibregl.Marker({ element: content })
        .setLngLat([position.lng, position.lat])
        .addTo(map);
      markers.set(id, marker);
    };

    const render = () => {
      const zoom = map.getZoom() ?? 0;
      const bounds = map.getBounds();
      const showLabels = zoom >= LABEL_ZOOM;

      if (renderIds) {
        const visible = new Set<string>();
        renderIds.forEach((id) => {
          const stop = stopMap.get(id);
          if (!stop || stop.stop_lat == null || stop.stop_lon == null) return;
          // Key encodes label state so markers are rebuilt when zoom crosses LABEL_ZOOM.
          const key = showLabels ? `${id}:L` : id;
          visible.add(key);
          addMarker(
            key,
            { lat: stop.stop_lat, lng: stop.stop_lon },
            buildStopContent(routeColor ?? stopFill(stop), showLabels ? stop.stop_name || "" : null),
            stop.stop_name,
          );
        });
        reconcile(visible);
        return;
      }

      if (zoom < MIN_ZOOM || !bounds) {
        clearAll();
        return;
      }
      const visible = new Set<string>();
      stopMap.forEach((stop, id) => {
        if (stop.stop_lat == null || stop.stop_lon == null) return;
        if (stop.location_type === 1) return; // skip parent stations
        const position = { lat: stop.stop_lat, lng: stop.stop_lon };
        if (!bounds.contains({ lng: position.lng, lat: position.lat })) return;
        visible.add(id);
        addMarker(id, position, buildStopContent(stopFill(stop), null), stop.stop_name);
      });
      reconcile(visible);
    };

    render();
    map.on("idle", render);
    return () => {
      map.off("idle", render);
      clearAll();
    };
  }, [map, stopMap, renderIds, routeColor]);

  return null;
}
