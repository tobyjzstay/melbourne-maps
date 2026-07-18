import { Route, RouteType } from "@/types/gtfs/route";
import { transit_realtime } from "gtfs-realtime-bindings";
import { getFleet } from "./lib/fleet";
import { getRouteColors } from "./util";

type IconSize = "sm" | "md" | "lg";

const DISPLAY_ID = false;
const DISPLAY_LABEL = false;

const BOX = { width: 35, height: 19 } as const;
const DEFAULT_SIZE: IconSize = "md";
const NIGHT_ROUTES = ["19", "67", "75", "86", "96", "109"];
const ROUTE_ID_PREFIX = "aus:vic:vic-";
const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.4,
} as const;

export function iconBox(size: IconSize = DEFAULT_SIZE) {
  const scale = SIZES[size];
  return { width: BOX.width * scale, height: BOX.height * scale };
}

export function Icon({
  route,
  size = DEFAULT_SIZE,
  showNightRoute,
  suffix = "",
  vehicle,
}: {
  route: Route;
  size?: IconSize;
  showNightRoute?: boolean;
  suffix?: string;
  vehicle?: transit_realtime.IVehiclePosition["vehicle"];
}) {
  const { backgroundColor, textColor } = getRouteColors(route);

  const scale = SIZES[size];

  const { route_short_name = "", route_type } = route;
  const { id } = vehicle || {};

  let displayName = getRouteCode(route) + suffix;
  if (vehicle) {
    if (DISPLAY_ID) displayName = id || "N/A";
    else if (DISPLAY_LABEL) displayName = getFleet(route_type, id || "")?.label || vehicle?.label || "N/A";
  }

  const nightRoute = showNightRoute && NIGHT_ROUTES.includes(route_short_name);

  return (
    <div
      className="absolute relative inline-flex items-center font-normal mr-1 shrink-0"
      style={{
        backgroundColor,
        color: textColor,
        fontFamily: "var(--font-network-sans)",
        fontSize: 13 * scale,
        height: BOX.height * scale,
        justifyContent: nightRoute ? "left" : "center",
        paddingLeft: nightRoute ? 15 - displayName.length * 4 + "px" : 0,
        width: BOX.width * scale,
      }}
    >
      {displayName}
      {nightRoute && (
        <span
          aria-hidden
          className="absolute align-left top-0 align-left"
          style={{
            fontFamily: "var(--font-yarra-trams)",
            fontSize: 22 * scale,
            lineHeight: 18 * scale + "px",
            right: (19 - displayName.length * 3) * scale,
            width: 6 * scale,
          }}
        >
          {"\uE950"}
        </span>
      )}
    </div>
  );
}

function getRouteCode(route: Route): typeof route.route_short_name {
  const { route_short_name, route_type } = route;
  let routeCode = route_short_name;
  switch (route_type) {
    case RouteType.Tram:
    case RouteType.Rail:
    case RouteType.LongDistanceRail:
    case RouteType.RegionalCoach:
    case RouteType.UrbanRail:
      routeCode = route.route_id.substring(ROUTE_ID_PREFIX.length).replace(/:$/, "").split("-")[1];
      break;
    case RouteType.Bus:
    case RouteType.RegionalBus:
      routeCode = route.route_id.split("-")[1];
      break;
  }
  return routeCode?.toUpperCase() || route_short_name;
}
