import { Route } from "@/types/routes";
import React from "react";
import { RouteIcon } from "./icon";
import { MapContext } from "./maps";

function byRouteNumber(a: Route, b: Route) {
  const na = parseInt(a.route_short_name ?? "", 10);
  const nb = parseInt(b.route_short_name ?? "", 10);
  if (na !== nb) return (isNaN(na) ? Infinity : na) - (isNaN(nb) ? Infinity : nb);
  return (a.route_short_name ?? "").localeCompare(b.route_short_name ?? "");
}

export function Filters() {
  const { map, routeMap, hiddenIds, setHiddenIds } =
    React.useContext(MapContext);

  const routes = React.useMemo(
    () => (routeMap ? Array.from(routeMap.values()).sort(byRouteNumber) : []),
    [routeMap],
  );

  if (!map || routes.length === 0) return null;

  const allVisible = routes.every((route) => !hiddenIds.has(route.route_id));

  // hiddenIds holds the routes to hide; toggling membership flips visibility.
  const toggle = (routeId: string) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });

  const toggleAll = () =>
    setHiddenIds(
      allVisible ? new Set(routes.map((route) => route.route_id)) : new Set(),
    );

  return (
    <div className="absolute left-3 top-3 z-10 flex max-h-[calc(100vh-1.5rem)] w-72 flex-col overflow-hidden rounded-xl bg-zinc-900/90 text-zinc-100 shadow-2xl ring-1 ring-white/10 backdrop-blur">
      <div className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
        <div>
          <h1 className="text-sm font-semibold">Melbourne Trams</h1>
          <p className="text-xs text-zinc-400">{routes.length} routes · live</p>
        </div>
        <button
          onClick={toggleAll}
          className="rounded-md bg-white/10 px-2 py-1 text-xs font-medium hover:bg-white/20"
        >
          {allVisible ? "Hide all" : "Show all"}
        </button>
      </div>
      <ul className="flex-1 overflow-y-auto py-1">
        {routes.map((route) => {
          const checked = !hiddenIds.has(route.route_id);
          return (
            <li key={route.route_id}>
              <label
                className="flex cursor-pointer items-center gap-3 px-4 py-1.5 hover:bg-white/5"
                style={{ opacity: checked ? 1 : 0.45 }}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggle(route.route_id)}
                  className="h-4 w-4 accent-emerald-500"
                />
                <RouteIcon route={route} size="sm" />
                <span className="truncate text-xs text-zinc-300">
                  {route.route_long_name}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
