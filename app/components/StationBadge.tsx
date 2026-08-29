import { RouteType, Stop } from "@/types/gtfs";
import React from "react";
import { MAP } from "../constants";
import { railStationIndex, stationCode } from "../lib/rail-stations";
import { MapContext, SelectedContext } from "../maps";
import { IconSize, RouteIcon } from "../route-icon";
import { getFitOffset } from "../useLayoutMode";

// The station route-badge ("MCE"), clickable: selecting it opens that station in the panel, the same as
// clicking its hull on the map. Shared by the stop panel's Connections grid and a disruption's Affected
// grid, so a station behaves identically wherever it's badged.
//
// A station with several platforms selects as a STATION (merged board across every platform); one with a
// single platform isn't a station in our model — buildRailStations keeps multi-platform ones only — so it
// selects that stop instead. When neither resolves (the stop data hasn't loaded, or the feed doesn't
// carry the station) the badge renders as plain, non-interactive text rather than a dead button.
export function StationBadge({
  stopId,
  size,
}: {
  stopId: string;
  size?: IconSize;
}) {
  const { map, stopMap } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const station = railStationIndex(stopMap).get(stopId);
  // Fall back to the station record itself, then to its lone platform.
  const stop: Stop | undefined =
    station || !stopMap
      ? undefined
      : (stopMap.get(stopId) ??
        [...stopMap.values()].find((s) => s.parent_station === stopId));

  const badge = (
    <RouteIcon
      routeType={RouteType.UrbanRail}
      code={stationCode(stopId)}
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
      // Fit the platforms, mirroring the map's own station click (app/rail-stations.tsx).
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
          { padding: 120, maxZoom: 17, offset: getFitOffset() },
        );
      return;
    }
    if (!stop) return;
    setSelected({ stop });
    if (map && stop.stop_lat != null && stop.stop_lon != null)
      map.flyTo({
        center: [stop.stop_lon, stop.stop_lat],
        zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop),
        offset: getFitOffset(),
      });
  };

  if (!station && !stop) return badge;

  return (
    <button
      type="button"
      onClick={select}
      title={station?.name ?? stop?.stop_name}
      // The badge carries its own mr-1; the button is a bare wrapper so the grid still measures a cell as
      // one icon. flex so it doesn't add the inline-block baseline gap under the badge.
      className="flex cursor-pointer rounded focus:outline-2 focus:outline-offset-1"
    >
      {badge}
    </button>
  );
}
