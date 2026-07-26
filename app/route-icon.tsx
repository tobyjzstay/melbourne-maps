import { Route, RouteType } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings";
import { getFleet } from "./lib/fleet";
import { getRouteColors } from "./util";

type IconSize = "sm" | "md" | "lg";

const BOX = { width: 35, height: 19 } as const;
const DEFAULT_SIZE: IconSize = "md";
const TRAM_NIGHT_ROUTES = ["19", "67", "75", "86", "96", "109"];
const BUS_NIGHT_ROUTES = [
  "150",
  "180",
  "207",
  "250",
  "357",
  "386",
  "406",
  "410",
  "420",
  "490",
  "630",
  "670",
  "693",
  "703",
  "703",
  "788",
  "833",
  "900",
  "900",
  "901",
  "905",
  "907",
  "908",
  "941",
  "943",
  "947",
  "949",
  "951",
  "953",
  "959",
  "965",
  "967",
  "978",
  "979",
  "981",
  "982",
];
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
  showVehicleId,
  showVehicleLabel,
  suffix = "",
  vehicle,
}: {
  route: Route;
  size?: IconSize;
  showNightRoute?: boolean;
  showVehicleId?: boolean;
  showVehicleLabel?: boolean;
  suffix?: string;
  vehicle?: transit_realtime.IVehiclePosition["vehicle"];
}) {
  const { backgroundColor, textColor } = getRouteColors(route);

  const scale = SIZES[size];

  const { route_type } = route;
  const { id: vehicleId } = vehicle || {};

  const routeCode = getRouteCode(route);
  let name = routeCode + suffix;
  if (vehicle) {
    const { ids: units, label } = getFleet(route_type, vehicleId || "") || {};
    if (showVehicleId) name = units?.map((u) => u.unit).join("\n") ?? vehicleId ?? "N/A";
    else if (showVehicleLabel) name = label || vehicle?.label || "N/A";
  }

  const nightRoute = showNightRoute && isNightRoute(route);

  const lines = name.includes("\n") ? name.split("\n").slice(0, 2) : null;
  const longestLine = lines ? lines.reduce((a, b) => (a.length >= b.length ? a : b), "") : name;

  return (
    <div
      className="absolute relative inline-flex items-center font-normal mr-1 shrink-0"
      style={{
        backgroundColor,
        color: textColor,
        flexDirection: lines ? "column" : undefined,
        fontFamily: "var(--font-network-sans)",
        fontSize: calculateFontSize(longestLine, scale, !!lines),
        height: BOX.height * scale,
        justifyContent: nightRoute ? "left" : "center",
        lineHeight: lines ? `${(BOX.height / 2) * scale}px` : undefined,
        paddingLeft: nightRoute ? 15 - name.length * 4 + "px" : 0,
        width: BOX.width * scale,
      }}
    >
      {lines ? lines.map((line, i) => <span key={i}>{line}</span>) : name}
      {nightRoute && (
        <span
          aria-hidden
          className="absolute align-left top-0 align-left"
          style={{
            fontFamily: "var(--font-yarra-trams)",
            fontSize: 22 * scale,
            lineHeight: 18 * scale + "px",
            right: (19 - name.length * 3) * scale,
            width: 6 * scale,
          }}
        >
          {"\uE950"}
        </span>
      )}
    </div>
  );
}

function isNightRoute(route: Route): boolean {
  const { route_short_name = "", route_type } = route;
  switch (route_type) {
    case RouteType.Tram:
      return TRAM_NIGHT_ROUTES.includes(route_short_name);
    case RouteType.Bus:
      return BUS_NIGHT_ROUTES.includes(route_short_name);
    default:
      return false;
  }
}

export function getRouteCode(route: Route): typeof route.route_short_name {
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
      if (route_short_name && route_short_name.length <= 3) routeCode = route_short_name;
      routeCode = route.route_id.split("-")[1];
      break;
  }
  return routeCode?.toUpperCase() || route_short_name;
}

function calculateFontSize(displayName: string, scale: (typeof SIZES)[IconSize], multiLine?: boolean): number {
  const max = multiLine ? 7 : 13;
  if (displayName.length < 4) return max * scale;
  if (displayName.length === 4) return Math.min(max, 12) * scale;
  return Math.min(max, (12 * 4) / (displayName.length - 0.5)) * scale;
}
