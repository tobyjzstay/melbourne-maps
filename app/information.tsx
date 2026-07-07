import { Direction } from "@/types/common";
import { Accessibility, ThermometerSnowflake } from "lucide-react";
import React from "react";
import { IconButton } from "./components/IconButton";
import { Panel } from "./components/Panel";
import { useIsOverflowing } from "./components/util";
import { RouteIcon } from "./icon";
import { getVehicleFleet } from "./lib/fleet";
import { MapContext } from "./maps";

export function Information() {
  const { map, routeMap, selected, setSelected } = React.useContext(MapContext);
  const { trip, vehicleId } = selected;
  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([trip?.route_id]);

  if (!map || !routeMap || !trip || !vehicleId) return null;

  const { route_id, trip_headsign } = trip;

  const route = routeMap.get(route_id);

  if (!route) return null;
  const { route_long_name } = route;

  const { image, class: label, accessible, airConditioned } = getVehicleFleet(vehicleId || "") || {};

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
          <p className="truncate text-md font-semibold">{trip_headsign}</p>
          <span ref={ref} className="relative block w-full overflow-hidden whitespace-nowrap text-ellipsis text-xs text-zinc-300">
            <span key={animationKey} className={`marquee${overflowing ? " animate-auto" : ""}`}>
              {route_long_name}
            </span>
          </span>
        </div>
        <IconButton onClick={clear} label="Clear selection">
          ✕
        </IconButton>
      </div>
      <p className="text-xs">{trip.direction_id === Direction.INBOUND ? "Inbound" : "Outbound"}</p>
      <div className="flex gap-1">
        {vehicleId && <p className="text-xs">Tram {vehicleId}</p>}
        {label && <p className="text-xs">{label}</p>}
        {accessible && <Accessibility className="size-4" />}
        {airConditioned && <ThermometerSnowflake className="size-4" />}
      </div>
      {image && (
        <div className="flex w-fit items-center justify-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/trams/${image}.png`} alt={label} className="block h-8" />
        </div>
      )}
    </Panel>
  );
}
