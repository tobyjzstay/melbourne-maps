import { Route } from "@/types/routes";
import { getRouteColors } from "./util";

type IconSize = "sm" | "md" | "lg";

const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.4,
} as const;

const BASE = {
  width: 35,
  height: 19,
  fontSize: 13,
} as const;

export function RouteIcon({ route, size = "md" }: { route: Route; size?: IconSize }) {
  const { backgroundColor, textColor } = getRouteColors(route);

  const scale = SIZES[size];

  const { route_short_name = "" } = route;

  const nightRoute = ["19", "67", "75", "86", "96", "109"].includes(route_short_name);

  return (
    <div
      className="absolute relative inline-flex items-center font-normal mr-2 shrink-0"
      style={{
        backgroundColor,
        color: textColor,
        fontFamily: "var(--font-network-sans)",
        fontSize: BASE.fontSize * scale,
        height: BASE.height * scale,
        width: BASE.width * scale,
        justifyContent: nightRoute ? "left" : "center",
        paddingLeft: nightRoute ? 15 - route_short_name.length * 4 + "px" : 0,
      }}
    >
      {route_short_name}
      {nightRoute && (
        <span
          aria-hidden
          className="absolute align-left top-0 align-left"
          style={{
            fontFamily: "var(--font-yarra-trams)",
            fontSize: 22 * scale,
            lineHeight: 18 * scale + "px",
            right: (19 - route_short_name.length * 3) * scale,
            width: 6 * scale,
          }}
        >
          {"\uE950"}
        </span>
      )}
    </div>
  );
}
