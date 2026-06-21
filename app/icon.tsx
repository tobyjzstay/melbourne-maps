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

  return (
    <div
      className="font-normal inline-block relative shrink-0 text-center"
      style={{
        backgroundColor,
        color: textColor,
        fontFamily: "var(--font-network-sans)",
        fontSize: BASE.fontSize * scale,
        height: BASE.height * scale,
        width: BASE.width * scale,
      }}
    >
      {route.route_short_name}
      {/* <span aria-hidden className="text-[22px]" style={{ fontFamily: "var(--font-yarra-trams)" }}>
        {"\uE950"}
      </span> */}
    </div>
  );
}
