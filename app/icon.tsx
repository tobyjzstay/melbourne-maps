import { Route } from "@/types/routes";
import { getRouteColors } from "./util";

type IconSize = "sm" | "md" | "lg";

const NIGHT_ROUTES = ["19", "67", "75", "86", "96", "109"];

const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.4,
} as const;

// Base icon-box dimensions (px) at scale 1. Single source of truth so overlays
// like the bearing arrow can position themselves relative to the real box.
const BOX = { width: 35, height: 19 } as const;

/** Rendered icon-box dimensions (px) for a given size. */
export function iconBox(size: IconSize) {
  const scale = SIZES[size];
  return { width: BOX.width * scale, height: BOX.height * scale };
}

export function RouteIcon({
  route,
  size = "md",
  showNightRoute,
  suffix = "",
}: {
  route: Route;
  size?: IconSize;
  showNightRoute?: boolean;
  // Appended to the route number when rendering a variant sub-route: "" for the
  // main route, "d" for a depot variant, "a" for any other. Classified by the
  // caller (filters), not here, since it depends on all trips on the geometry.
  suffix?: string;
}) {
  const { backgroundColor, textColor } = getRouteColors(route);

  const scale = SIZES[size];

  const { route_short_name = "" } = route;
  const displayName = route_short_name + suffix;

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
