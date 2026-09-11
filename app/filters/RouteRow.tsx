import { Disruption } from "@/types/disruptions";
import { Route } from "@/types/gtfs";
import { ChevronRight, CircleAlert } from "lucide-react";
import { Checkbox } from "../components/Checkbox";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { countActiveDisruptions } from "../lib/disruptions";
import { RouteIcon, useRowIconSize } from "../route-icon";
import { ShapeMeta } from "../util";
import { getName } from "./format";
import { RouteVariants } from "./RouteVariants";
import { routeStatus } from "./status";
import { Variant } from "./types";

type RouteRowProps = {
  route: Route;
  checked: boolean;
  // Desktop/tablet: whether the route's variants show inline (single-open). Always false on mobile, where
  // the row drills into a route-variants page instead of expanding.
  expanded: boolean;
  variants: Variant[];
  liveShapeIds: Set<string>;
  trackerShapeIds: Set<string>;
  now: number; // wall-clock ms, ticked by Filters — drives each variant's time-aware status dot
  disruptions: Disruption[]; // alerts affecting this route group, active or planned (empty when none)
  shapeMetaMap: Map<string, ShapeMeta> | null;
  mainShapeIds: Set<string>;
  onToggle: () => void;
  onToggleExpanded: () => void;
  onSelectVariant: (variant: Variant) => void;
};

export function RouteRow({
  route,
  checked,
  expanded,
  variants,
  liveShapeIds,
  trackerShapeIds,
  now,
  disruptions,
  shapeMetaMap,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  const { route_short_name, route_long_name } = route;
  // Steps with the row's own text: 14px text keeps the lg badge, 12px keeps md.
  const iconSize = useRowIconSize();

  const name = getName(route.route_type, route_long_name ?? route_short_name);

  // No variants (a shapeless route, or the "Active today" filter pruned them all) → nothing to expand or
  // select, so the row is inert: no checkbox, and the header button is disabled (no hover/pointer).
  const hasVariants = variants.length > 0;

  return (
    <li>
      {/* The button fills the whole visual row (full width + px-2 + hover fill) so its clickable area
          matches the fill exactly — no dead strip in the padding. The checkbox is overlaid on the button's
          leading slot rather than being a sibling that shrinks the button. relative wrapper scopes the
          overlay to the row (not the expanded variants below). One list row tall (--list-row-h) + py-1/compact:py-0.5. */}
      <div className="relative">
        <button
          type="button"
          onClick={onToggleExpanded}
          disabled={!hasVariants}
          className={cn(
            // Disabled (no variants) dims to match disabled IconButtons.
            "group flex min-h-(--list-row-h) w-full items-center gap-2 rounded px-2 py-1 text-left compact:py-0.5 disabled:cursor-not-allowed disabled:opacity-30",
            hasVariants && "cursor-pointer hover:bg-hover",
          )}
        >
          {/* Leading slot the checkbox overlays (variant-less rows keep it as a spacer so content lines up). */}
          <span className="size-5 shrink-0 compact:size-4" aria-hidden />
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <RouteIcon route={route} size={iconSize} showNightRoute />
            <Marquee className="w-0 flex-1 font-semibold text-sm compact:text-xs">
              {name}
            </Marquee>
            {/* Only something happening NOW earns the alert glyph. A route with nothing but planned works
                stays unmarked — the disruption is still there in its info panel, but flagging every route
                with a car-park closure booked for next March would mark most of the network and make the
                icon meaningless. */}
            {countActiveDisruptions(disruptions) > 0 && (
              <Icon className="text-alert-disruption" icon={CircleAlert} />
            )}
            {hasVariants && (
              <span className="flex items-center gap-1">
                <StatusDot
                  status={routeStatus(
                    variants,
                    liveShapeIds,
                    trackerShapeIds,
                    now,
                  )}
                />
                <Icon
                  icon={ChevronRight}
                  control
                  className={cn("transition", expanded && "rotate-90")}
                />
              </span>
            )}
          </span>
        </button>
        {hasVariants && (
          // Overlaid on the button's leading slot (left-2 = px-2). It's a later sibling, so it sits on
          // top and takes its own clicks; the checkbox stops propagation, and the button underneath is a
          // sibling (not an ancestor), so a checkbox click never toggles the row.
          <span className="absolute inset-y-0 left-2 flex items-center">
            <Checkbox checked={checked} onChange={onToggle} />
          </span>
        )}
      </div>
      {/* Inline variants (desktop/tablet, single-open). On mobile `expanded` is forced false — tapping the
          row drills into the route-variants page instead (see Filters). */}
      {expanded && hasVariants && (
        <div className="pb-1">
          <RouteVariants
            route={route}
            variants={variants}
            liveShapeIds={liveShapeIds}
            trackerShapeIds={trackerShapeIds}
            now={now}
            shapeMetaMap={shapeMetaMap}
            mainShapeIds={mainShapeIds}
            onSelectVariant={onSelectVariant}
          />
        </div>
      )}
    </li>
  );
}
