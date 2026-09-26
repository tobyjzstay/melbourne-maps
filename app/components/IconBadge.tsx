import { Route, RouteType, Stop } from "@/types/gtfs";
import React from "react";
import { FilterNavContext } from "../FilterNavContext";
import { getName } from "../filters/format";
import { IconEntry } from "../lib/icon-order";
import { railStationIndex, stationCode } from "../lib/rail-stations";
import { MapContext, SelectedContext } from "../map/maps";
import { IconSize, RouteIcon } from "./RouteIcon";
import { focusZoom, getFitOffset } from "../hooks/useLayoutMode";

export function IconBadge({
  entry,
  size,
}: {
  entry: IconEntry;
  size?: IconSize;
}) {
  if (entry.kind === "station")
    return <StationBadge size={size} stopId={entry.stopId} />;
  // A service TramTracker names that this feed has no route for (bus 340). The badge still says what
  // connects here — number, in the mode's colour — but there is no route to reveal, so it is plain text
  // rather than a button that leads nowhere.
  if (entry.kind === "unmatched")
    return (
      <RouteIcon code={entry.number} routeType={entry.routeType} size={size} />
    );
  return <RouteBadge route={entry.route} size={size} />;
}

function BadgeButton({
  children,
  onClick,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string | undefined;
}) {
  return (
    <button
      className="flex cursor-pointer rounded focus:outline-2 focus:outline-offset-1"
      onClick={onClick}
      title={title}
      type="button"
    >
      {children}
    </button>
  );
}

function StationBadge({ stopId, size }: { size?: IconSize; stopId: string }) {
  const { map, stopMap } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const station = railStationIndex(stopMap).get(stopId);
  const stop: Stop | undefined =
    station || !stopMap
      ? undefined
      : (stopMap.get(stopId) ??
        [...stopMap.values()].find((s) => s.parent_station === stopId));

  const badge = (
    <RouteIcon
      code={stationCode(stopId)}
      routeType={RouteType.UrbanRail}
      size={size}
    />
  );

  const select = () => {
    if (station) {
      setSelected({
        station: {
          id: station.id,
          name: station.name,
          stopIds: station.stops.map((s) => s.stop_id),
          stops: station.stops,
        },
      });
      const lats = station.stops
        .map((s) => s.stop_lat)
        .filter((v): v is number => v != null);
      const lons = station.stops
        .map((s) => s.stop_lon)
        .filter((v): v is number => v != null);
      if (map && lats.length && lons.length)
        map.fitBounds(
          [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ],
          {
            padding: 120,
            maxZoom: focusZoom(),
            offset: getFitOffset(),
          },
        );
      return;
    }
    if (!stop) return;
    setSelected({ stop });
    if (map && stop.stop_lat != null && stop.stop_lon != null)
      map.flyTo({
        center: [stop.stop_lon, stop.stop_lat],
        zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
        offset: getFitOffset(),
      });
  };

  if (!station && !stop) return badge;

  return (
    <BadgeButton onClick={select} title={station?.name ?? stop?.stop_name}>
      {badge}
    </BadgeButton>
  );
}

function RouteBadge({ route, size }: { route: Route; size?: IconSize }) {
  const { revealRoute } = React.useContext(FilterNavContext);

  const badge = <RouteIcon route={route} size={size} />;
  if (!revealRoute) return badge;

  return (
    <BadgeButton
      onClick={() => revealRoute(route)}
      title={getName(
        route.route_type,
        route.route_long_name ?? route.route_short_name,
      )}
    >
      {badge}
    </BadgeButton>
  );
}
