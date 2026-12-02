import type { Route } from "@/types/route";
import { ChevronRight, CircleAlert } from "lucide-react";
import React from "react";
import { Checkbox } from "../components/Checkbox";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { ShapeDetail } from "@/types/shape";
import { getName } from "./format";
import { RouteVariants } from "./RouteVariants";
import { Status } from "../lib/status";
import { routeStatus } from "./status";
import { Variant } from "./types";

type RouteRowProps = {
  checked: boolean;
  /** The route group has an active alert (tested server-side, see SyncSections.disruptions, so the row
   *  and its panel can't disagree). */
  disrupted?: boolean;
  // Desktop/tablet: the variants show inline (single-open). Always false on mobile, which drills into a
  // page.
  expanded: boolean;
  liveShapeIds: Set<string>;
  /** Whether this route's shapes have been fetched — see hasVariants. */
  loaded: boolean;
  mainShapeIds: Set<string>;
  now: number; // wall-clock ms, ticked by Filters
  onSelectVariant: (variant: Variant) => void;
  onToggle: () => void;
  onToggleExpanded: () => void;
  route: Route;
  shapeDetails: Map<string, ShapeDetail> | null;
  /** The server's dot for this route group (see RouteStatusContext). Null is no dot. */
  syncStatus?: Status | null;
  trackerShapeIds: Set<string>;
  unplacedShapeIds: Set<string>;
  variants: Variant[];
};

export function RouteRow({
  route,
  syncStatus = null,
  checked,
  loaded,
  expanded,
  variants,
  liveShapeIds,
  unplacedShapeIds,
  trackerShapeIds,
  now,
  disrupted = false,
  shapeDetails,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  const { shortName, longName } = route;
  // Expanding scrolls the row into view, since the variants open below it. It also fires on mount with
  // `expanded` already true, so an information-panel route badge (IconBadge.tsx) lands on a visible row.
  // "nearest" leaves a visible row in place.
  const rowRef = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (expanded) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  // 14px text keeps the lg badge, 12px md.
  const iconSize = useRowIconSize();

  const name = getName(route.type, longName ?? shortName);

  // No variants: the row is inert (no checkbox, header disabled). But variants are fetched when a row is
  // opened, so until `loaded` an unopened row must stay live or it could never be opened.
  const hasVariants = variants.length > 0 || !loaded;
  return (
    <li ref={rowRef}>
      {/* The button fills the whole row so its clickable area matches the hover fill. The checkbox is
          overlaid on its leading slot rather than a sibling that shrinks it; the relative wrapper scopes
          the overlay to the row. */}
      <div className="relative">
        <button
          className={cn(
            "group flex min-h-(--list-row-h) w-full items-center gap-2 rounded px-2 py-1 text-left compact:py-0.5 disabled:cursor-not-allowed disabled:opacity-30",
            hasVariants && "cursor-pointer hover:bg-hover",
          )}
          disabled={!hasVariants}
          onClick={onToggleExpanded}
          type="button"
        >
          {/* Leading slot the checkbox overlays (a spacer on variant-less rows). */}
          <span aria-hidden className="size-5 shrink-0 compact:size-4" />
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <RouteIcon route={route} showNightRoute size={iconSize} />
            <Marquee className="w-0 flex-1 font-semibold text-sm compact:text-xs">
              {name}
            </Marquee>
            {/* Only an active disruption earns the glyph: flagging every route with planned works would
                mark most of the network. */}
            {disrupted && (
              <Icon className="text-alert-disruption" icon={CircleAlert} />
            )}
            {hasVariants && (
              <span className="flex items-center gap-1">
                {/* Per-variant dots once the variants are loaded (they carry the full timetable); until
                    then, for most of the list forever, the server's route Status (see
                    SyncSections.routes). They can disagree only where a route's service has a gap (see
                    RouteSchedule). */}
                <StatusDot
                  status={
                    variants.length > 0
                      ? routeStatus(
                          variants,
                          liveShapeIds,
                          trackerShapeIds,
                          unplacedShapeIds,
                          now,
                        )
                      : syncStatus
                  }
                />
                <Icon
                  className={cn("transition", expanded && "rotate-90")}
                  icon={ChevronRight}
                />
              </span>
            )}
          </span>
        </button>
        {hasVariants && (
          // Overlaid on the button's leading slot (left-2 = px-2). The button is a sibling, not an
          // ancestor, so a checkbox click never toggles the row.
          <span className="absolute inset-y-0 left-2 flex items-center">
            <Checkbox checked={checked} onChange={onToggle} />
          </span>
        )}
      </div>
      {/* Inline variants (desktop/tablet). On mobile `expanded` is always false and the row drills
          instead (see Filters). */}
      {expanded && hasVariants && (
        <div className="pb-1">
          <RouteVariants
            liveShapeIds={liveShapeIds}
            mainShapeIds={mainShapeIds}
            now={now}
            onSelectVariant={onSelectVariant}
            route={route}
            shapeDetails={shapeDetails}
            trackerShapeIds={trackerShapeIds}
            unplacedShapeIds={unplacedShapeIds}
            variants={variants}
          />
        </div>
      )}
    </li>
  );
}
