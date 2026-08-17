import { Route } from "@/types/gtfs";
import { ChevronRight } from "lucide-react";
import { Checkbox } from "../components/Checkbox";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { RouteIcon } from "../route-icon";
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
  now: number; // wall-clock ms, ticked by Filters — drives each variant's time-aware status dot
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
  now,
  shapeMetaMap,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  const { route_short_name, route_long_name } = route;

  const name = getName(route.route_type, route_long_name ?? route_short_name);

  return (
    <li>
      {/* min-h-7 → 28px touch target on mobile (min-height wins over max-h-6); md+ keeps the 24px row. */}
      <div className="flex min-h-7 items-center gap-2 rounded px-2 py-1 max-h-6 hover:bg-hover md:min-h-0">
        {variants.length > 0 ? (
          <Checkbox checked={checked} onChange={onToggle} />
        ) : (
          // Spacer aligning variant-less rows' content with the checkboxed ones (same 20/16px box).
          <div className="size-5 shrink-0 md:size-4" aria-hidden />
        )}
        <button
          type="button"
          onClick={onToggleExpanded}
          className="group flex flex-1 cursor-pointer items-center gap-1 text-left"
        >
          <RouteIcon route={route} showNightRoute />
          <Marquee className="w-0 flex-1 font-semibold text-sm md:text-xs">
            {name}
          </Marquee>
          {variants.length > 0 && (
            <div className="flex items-center gap-1">
              <Icon
                icon={ChevronRight}
                control
                className={cn("transition", expanded && "rotate-90")}
              />
              <StatusDot status={routeStatus(variants, liveShapeIds, now)} />
            </div>
          )}
        </button>
      </div>
      {/* Inline variants (desktop/tablet, single-open). On mobile `expanded` is forced false — tapping the
          row drills into the route-variants page instead (see Filters). */}
      {expanded && variants.length > 0 && (
        <div className="pb-1">
          <RouteVariants
            route={route}
            variants={variants}
            liveShapeIds={liveShapeIds}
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
