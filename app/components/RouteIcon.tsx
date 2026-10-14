import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import { RouteType } from "@/types/gtfs";
import type { Route } from "@/types/route";
import { transit_realtime } from "gtfs-realtime-bindings";
import { useCompact } from "../hooks/useLayoutMode";
import { getFleet } from "../lib/fleet";
import { getRouteCode, getRouteColors } from "../lib/routes";

const SIZE_ORDER = ["sm", "md", "lg", "xl"] as const;

export type IconSize = (typeof SIZE_ORDER)[number];

export const BOX = { width: 35, height: 19 } as const;
export const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.1,
  xl: 1.4,
} as const satisfies Record<IconSize, number>;

const DEFAULT_SIZE: IconSize = "md";
const FALLBACK_NAME = "N/A";

export function useRowIconSize(compactSize: IconSize = DEFAULT_SIZE): IconSize {
  return useCompact()
    ? compactSize
    : SIZE_ORDER[
        Math.min(SIZE_ORDER.indexOf(compactSize) + 1, SIZE_ORDER.length - 1)
      ];
}

export function iconBox(size: IconSize = DEFAULT_SIZE) {
  const scale = SIZES[size];

  return { width: BOX.width * scale, height: BOX.height * scale };
}

export function RouteIcon({
  route,
  size = DEFAULT_SIZE,
  showNightRoute,
  showVehicleId,
  showVehicleLabel,
  suffix = "",
  vehicle,
  routeType,
  code,
}: {
  code?: string;
  route?: Route;
  routeType?: RouteType;
  showNightRoute?: boolean;
  showVehicleId?: boolean;
  showVehicleLabel?: boolean;
  size?: IconSize;
  suffix?: string;
  vehicle?: transit_realtime.IVehiclePosition["vehicle"];
}) {
  const { color: backgroundColor, textColor } = getRouteColors(
    route,
    routeType,
  );

  const scale = SIZES[size];

  const { type } = route ?? {};
  const { id: vehicleId } = vehicle ?? {};

  const routeCode = code ?? (route ? getRouteCode(route) : FALLBACK_NAME);
  let name = routeCode + suffix;
  if (showVehicleId || showVehicleLabel) {
    const { ids: units, label } = getFleet(type, vehicleId ?? "") ?? {};
    name = showVehicleId
      ? units?.map((u) => u.unit).join("\n") || vehicleId || FALLBACK_NAME
      : label || vehicle?.label || FALLBACK_NAME;
  }

  const nightRoute = showNightRoute && route && isNightRoute(route);

  const lines = iconLines(name);
  const multiLine = lines.length > 1;

  return (
    <div
      className="relative inline-flex items-center font-normal mr-1 shrink-0"
      style={{
        backgroundColor,
        color: textColor,
        flexDirection: multiLine ? "column" : undefined,
        fontFamily: "var(--font-network-sans)",
        fontSize: calculateFontSize(name, scale),
        height: BOX.height * scale,
        justifyContent: nightRoute ? "left" : "center",
        lineHeight: multiLine ? `${(BOX.height / 2) * scale}px` : undefined,
        paddingLeft: nightRoute ? 15 - name.length * 4 + "px" : 0,
        width: BOX.width * scale,
      }}
    >
      {multiLine ? lines.map((line, i) => <span key={i}>{line}</span>) : name}
      {nightRoute && (
        <span
          aria-hidden
          className="absolute top-0"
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
  if (route.type !== RouteType.Tram && route.type !== RouteType.Bus)
    return false;

  return NIGHT_ROUTE_IDS.has(route.id);
}

const iconLines = (name: string): string[] => name.split("\n").slice(0, 2);

export function calculateFontSize(text: string, scale: number): number {
  const lines = iconLines(text);
  const longest = lines.reduce((a, b) => (a.length >= b.length ? a : b));
  const max = lines.length > 1 ? 7 : 13;

  if (longest.length < 4) return max * scale;
  if (longest.length === 4) return Math.min(max, 12) * scale;

  return Math.min(max, (12 * 4) / (longest.length - 0.5)) * scale;
}
