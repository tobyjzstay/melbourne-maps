import { Direction } from "@/types/common";
import React from "react";
import { RouteIcon } from "./icon";
import { MapContext } from "./maps";

// Melbourne tram fleet numbers encode the class; ranges per the fleet diagram.
// Returns the class label + matching diagram in /public/trams.
function tramInfo(vehicleId: string): { label: string; image: string } | null {
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;
  if (n >= 6001 && n <= 6200) return { label: "E class", image: "e" };
  if (n >= 5101 && n <= 5199) return { label: "C2 class", image: "c2" };
  if (n >= 5001 && n <= 5099) return { label: "D2 class", image: "d2" };
  if (n >= 3501 && n <= 3599) return { label: "D1 class", image: "d1" };
  if (n >= 3001 && n <= 3099) return { label: "C1 class", image: "c1" };
  if (n >= 2001 && n <= 2199) return { label: "B class", image: "b" };
  if (n >= 856 && n <= 1020) return { label: "W8 class", image: "w8" };
  if (n >= 231 && n <= 400) return { label: "A class", image: "a" };
  if (n >= 100 && n <= 230) return { label: "Z3 class", image: "z" };
  return null;
}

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
          {vehicleId && (
            <p className="mt-1 text-xs text-zinc-400">
              Tram{" "}
              <span className="font-semibold text-zinc-200">{vehicleId}</span>
              {tram && <span className="text-zinc-500"> · {tram.label}</span>}
            </p>
          )}
        </div>
        <button
          onClick={clear}
          aria-label="Clear selection"
          className="rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/10 hover:text-zinc-100"
        >
          ✕
        </button>
      </div>

      {tram && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/trams/${tram.image}.png`}
          alt={`${tram.label} tram`}
          className="mx-auto mt-3 block h-auto max-w-full"
        />
      )}
    </div>
  );
}
