import { Direction } from "@/types/common";
import React from "react";
import { RouteIcon } from "./icon";
import { MapContext } from "./maps";

// Melbourne tram fleet numbers encode the class; ranges per the fleet diagram.
// Returns the class label + matching diagram in /public/trams.
function tramInfo(vehicleId: string): { label: string; image: string } | null {
  const n = parseInt(vehicleId, 10);
  if (Number.isNaN(n)) return null;
  if (n >= 856 && n <= 1020) return { label: "W8-Class", image: "w8" };
  if (n >= 116 && n <= 230) return { label: "Z-Class", image: "z" };
  if (n >= 232 && n <= 300) return { label: "A-Class", image: "a" };
  if (n >= 2003 && n <= 2132) return { label: "B-Class", image: "b" };
  if (n >= 3001 && n <= 3036) return { label: "C1-Class", image: "c1" };
  if ([5103, 5106, 5111, 5113, 5123].includes(n)) return { label: "C2-Class", image: "c2" };
  if (n >= 3501 && n <= 3538) return { label: "D1-Class", image: "d1" };
  if (n >= 5001 && n <= 5021) return { label: "D2-Class", image: "d2" };
  if ([6018, 6019, 6023, 6029, 6030, 6043, 6059].includes(n)) return { label: "E1.5-Class", image: "e" };
  if (n >= 6001 && n <= 6050) return { label: "E1-Class", image: "e" };
  if (n >= 6051 && n <= 6100) return { label: "E2-Class", image: "e" };
  return null;
}

export function Information() {
  const { map, routeMap, selected, setSelected } = React.useContext(MapContext);

  if (!map || !selected.trip || !routeMap) return null;

  const { trip, vehicleId } = selected;
  const route = routeMap.get(trip.route_id);
  if (!route) return null;

  console.log(route, trip, vehicleId);

  const tram = vehicleId ? tramInfo(vehicleId) : null;

  const clear = () =>
    setSelected((prev) => {
      prev.polylines.forEach((polyline) => polyline.setMap(null));
      return { polylines: [], trip: null };
    });

  return (
    <div className="absolute bottom-3 left-3 z-10 w-80 rounded-xl bg-zinc-900/90 p-4 text-zinc-100 shadow-2xl ring-1 ring-white/10 backdrop-blur gap-2 flex flex-col">
      <div className="flex items-center gap-2">
        <RouteIcon route={route} size="lg" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-md font-semibold">{trip.trip_headsign}</p>
          {trip.trip_headsign && <p className="truncate text-xs">{route.route_long_name}</p>}
        </div>
        <button
          onClick={clear}
          className="rounded-md px-2 py-1 text-muted hover:bg-white/10 hover:text-zinc-100"
        >
          ✕
        </button>
      </div>
      <p className="text-xs">{trip.direction_id === Direction.INBOUND ? "Inbound" : "Outbound"}</p>
      {vehicleId && (
        <p className="text-xs">
          Tram {vehicleId}
          {tram && <span> · {tram.label}</span>}
        </p>
      )}

      {tram && (
        <div className="p-2 bg-white rounded-md items-center flex justify-center w-fit">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/trams/${tram.image}.jpg`} alt={`${tram.label} tram`} className="block h-8" />
        </div>
      )}
    </div>
  );
}
