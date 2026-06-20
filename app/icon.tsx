import { Route } from "@/types/routes";
import { getRouteColors } from "./util";

type IconSize = "sm" | "md" | "lg";

const DIMENSIONS: Record<IconSize, number> = { sm: 20, md: 26, lg: 32 };

export function RouteIcon({
  route,
  size = "md",
}: {
  route: Route;
  size?: IconSize;
}) {
  const { backgroundColor, strokeColor, textColor } = getRouteColors(route);
  const dim = DIMENSIONS[size];

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        minWidth: dim,
        height: dim,
        padding: "0 6px",
        borderRadius: 9999,
        backgroundColor,
        border: `2px solid ${strokeColor}`,
        boxShadow: "0 1px 3px rgba(0,0,0,0.4)",
        fontFamily: "system-ui, -apple-system, sans-serif",
        fontWeight: 700,
        fontSize: Math.round(dim * 0.5),
        lineHeight: 1,
        color: textColor,
        boxSizing: "border-box",
      }}
    >
      {route.route_short_name}
    </div>
  );
}
