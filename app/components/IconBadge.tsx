import type { Route } from "@/types/route";
import { RouteType } from "@/types/gtfs";
import React from "react";
import { FilterNavContext } from "../FilterNavContext";
import { getName } from "../filters/format";
import { getStops } from "../util";
import { TRAIN_STATION_IDS } from "@/generated/stations";
import { IconEntry } from "../lib/icon-order";
import { buildRailStations, stationCode } from "../lib/rail-stations";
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

// Station id → name (the generated table is keyed the other way).
const STATION_NAMES = new Map<string, string>(
  Object.entries(TRAIN_STATION_IDS).map(([name, id]) => [id, name]),
);

function StationBadge({ stopId, size }: { size?: IconSize; stopId: string }) {
  const { map } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const badge = (
    <RouteIcon
      code={stationCode(stopId)}
      routeType={RouteType.UrbanRail}
      size={size}
    />
  );

  // Fetched on click, not read from the stop map: the map holds only the modes switched on, and a tram
  // stop's Ripponlea badge must open the station either way. The station id returns the station and its
  // platforms.
  const select = async () => {
    const rows = await getStops([stopId]);
    if (rows.length === 0) return;
    // Platforms only, so buildRailStations names the station from a platform rather than the feed's
    // verbose "Flinders Street Railway Station", and applies its other rules (boardable, rail modes, two
    // platforms).
    const platforms = new Map(
      rows.filter((row) => row.id !== stopId).map((row) => [row.id, row]),
    );
    const station = buildRailStations(platforms).find(
      (candidate) => candidate.id === stopId,
    );
    if (station) {
      setSelected({
        station: {
          id: station.id,
          name: station.name,
          stopIds: station.stops.map((s) => s.id),
          stops: station.stops,
        },
      });
      const lats = station.stops
        .map((s) => s.lat)
        .filter((v): v is number => v != null);
      const lons = station.stops
        .map((s) => s.lon)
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
    // Not a multi-platform station: open the station record if that was asked for, else its one platform.
    const stop = rows.find((row) => row.id === stopId) ?? rows[0];
    if (!stop) return;
    setSelected({ stop });
    if (map && stop.lat != null && stop.lon != null)
      map.flyTo({
        center: [stop.lon, stop.lat],
        zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
        offset: getFitOffset(),
      });
  };

  // Always clickable: what the id resolves to is only known once fetched, and gating the click would make
  // the badge depend on which modes are loaded.
  return (
    <BadgeButton onClick={select} title={STATION_NAMES.get(stopId)}>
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
        route.type,
        route.longName ?? route.shortName,
      )}
    >
      {badge}
    </BadgeButton>
  );
}
