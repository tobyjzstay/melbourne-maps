import type { Route } from "@/types/route";
import { NIGHT_ROUTE_IDS } from "@/app/lib/night-routes";
import { useCompact } from "../hooks/useLayoutMode";
import { RouteType } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings";
import { getFleet } from "../lib/fleet";
import { getRouteCode, getRouteColors } from "../lib/routes";

export type IconSize = "sm" | "md" | "lg" | "xl";

export const BOX = { width: 35, height: 19 } as const;
export const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.1,
  xl: 1.4,
} as const;

const DEFAULT_SIZE: IconSize = "md";
const FALLBACK_NAME = "N/A";

// One step up the ladder. xl is the top — nothing grows past the panel headers.
const ROOMIER: Record<IconSize, IconSize> = {
  sm: "md",
  md: "lg",
  lg: "xl",
  xl: "xl",
};

/** Sizes a badge that sits beside a list row's TEXT, so the two step together.
 *
 *  A row is 32px tall with 14px text for a finger and 24px with 12px text for a mouse (the `compact:`
 *  variant — see globals.css), and the badge was a fixed size through both: right against the small row,
 *  undersized against the big one. It can't ride the variant itself, because its box and font size are
 *  computed here in JS from the text it has to fit (see calculateFontSize).
 *
 *  `compactSize` is the size to KEEP when the row is compact; a roomy row gets the next one up. Passing
 *  it preserves whatever relationship a caller already had — the nested variant rows stay one step under
 *  the route rows they hang below, at both densities, instead of each site hard-coding two sizes.
 *
 *  A hook and not a read, because nothing else re-renders a row when the pointer changes. */
export function useRowIconSize(compactSize: IconSize = DEFAULT_SIZE): IconSize {
  return useCompact() ? compactSize : ROOMIER[compactSize];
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
  // Overrides the badge text — e.g. a station code ("MCE") when there's no route.
  code?: string;
  // Optional: with no route (e.g. a not-live "dummy" fleet vehicle, or a station) the badge takes the mode's
  // colour — pass `routeType` so it knows which mode (else it falls back to the unknown-route colour).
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
  // Asked of the TOGGLE, not of the vehicle. A marker with nothing behind it to name — a trip GTFS-R
  // predicts the stops of while no vehicle reports running it, which is most of the tram fleet whenever
  // TramTracker is down — has no id and no class, and gating on `vehicle` left it showing its ROUTE
  // instead: flip "IDs" on and 95 of 166 markers went on reading 78, 11, 86 as though those were fleet
  // numbers. The badge answers the question it was asked, and N/A is the answer for these.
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
