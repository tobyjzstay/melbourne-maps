import { Direction } from "@/types/common";
import React from "react";
import { RouteIcon } from "./icon";
import { MapContext } from "./maps";

export function Information() {
  const { map, routeMap, selected, setSelected } =
    React.useContext(MapContext);

  if (!map || !selected.trip || !routeMap) return null;

  const { trip } = selected;
  const route = routeMap.get(trip.route_id);
  if (!route) return null;

  const clear = () =>
    setSelected((prev) => {
      prev.polylines.forEach((polyline) => polyline.setMap(null));
      return { polylines: [], trip: null };
    });

  return (
    <div className="absolute bottom-3 left-3 z-10 w-72 rounded-xl bg-zinc-900/90 p-4 text-zinc-100 shadow-2xl ring-1 ring-white/10 backdrop-blur">
      <div className="flex items-start gap-3">
        <RouteIcon route={route} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {route.route_long_name}
          </p>
          {trip.trip_headsign && (
            <p className="truncate text-xs text-zinc-400">
              To {trip.trip_headsign}
            </p>
          )}
          <p className="mt-1 text-xs text-zinc-500">
            {trip.direction_id === Direction.INBOUND ? "Inbound" : "Outbound"}
          </p>
        </div>
        <button
          onClick={clear}
          aria-label="Clear selection"
          className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
        >
          ✕
        </button>
      </div>
    </div>
  );
}
