import { Direction } from "@/types/common";
import React from "react";
import { IconButton } from "./components/IconButton";
import { Panel } from "./components/Panel";
import { RouteIcon } from "./icon";
import { tramInfo } from "./lib/fleet";
import { MapContext } from "./maps";

export function Information() {
  const { map, routeMap, selected, setSelected } = React.useContext(MapContext);

  if (!map || !selected.trip || !routeMap) return null;

  const { trip, vehicleId } = selected;
  const route = routeMap.get(trip.route_id);
  if (!route) return null;

  const tram = vehicleId ? tramInfo(vehicleId) : null;

  const clear = () =>
    setSelected((prev) => {
      prev.polylines.forEach((polyline) => polyline.setMap(null));
      return { polylines: [], trip: null };
    });

  return (
    <Panel className="bottom-3 left-3 flex w-80 flex-col gap-2 p-4">
      <div className="flex items-center gap-2">
        <RouteIcon route={route} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-md font-semibold">{trip.trip_headsign}</p>
          {trip.trip_headsign && (
            <p className="truncate text-xs">{route.route_long_name}</p>
          )}
        </div>
        <IconButton onClick={clear} label="Clear selection">
          ✕
        </IconButton>
      </div>
      <p className="text-xs">
        {trip.direction_id === Direction.INBOUND ? "Inbound" : "Outbound"}
      </p>
      {vehicleId && (
        <p className="text-xs">
          Tram {vehicleId}
          {tram && <span> · {tram.label}</span>}
        </p>
      )}

      {tram && (
        <div className="flex w-fit items-center justify-center rounded-md bg-white p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/trams/${tram.image}.jpg`}
            alt={`${tram.label} tram`}
            className="block h-8"
          />
        </div>
      )}
    </Panel>
  );
}
