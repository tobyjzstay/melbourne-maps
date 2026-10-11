import type { Route, RouteSchedule } from "@/types/route";
import { Disruption } from "@/types/disruptions";
import { ChevronRight, CircleAlert } from "lucide-react";
import React from "react";
import { Checkbox } from "../components/Checkbox";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { countActiveDisruptions } from "../lib/disruptions";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { ShapeDetail } from "@/types/shape";
import { getName } from "./format";
import { RouteVariants } from "./RouteVariants";
import { routeScheduleStatus, routeStatus } from "./status";
import { Variant } from "./types";

type RouteRowProps = {
  checked: boolean;
  disruptions: Disruption[]; // alerts affecting this route group, active or planned (empty when none)
  // Desktop/tablet: whether the route's variants show inline (single-open). Always false on mobile, where
  // the row drills into a route-variants page instead of expanding.
  expanded: boolean;
  liveShapeIds: Set<string>;
  /** Whether this route's shapes have been fetched — see hasVariants. */
  loaded: boolean;
  mainShapeIds: Set<string>;
  now: number; // wall-clock ms, ticked by Filters — drives each variant's time-aware status dot
  onSelectVariant: (variant: Variant) => void;
  onToggle: () => void;
  onToggleExpanded: () => void;
  route: Route;
  /** When this route runs, merged across the group's members — the dot's source before the group's
   *  shapes have been fetched. Undefined until the summary lands, or for a route it has nothing on. */
  schedule?: RouteSchedule;
  /** Something is running this route right now, by route rather than by shape (see LiveRoutesContext).
   *  The coarse half of the same answer `liveShapeIds` gives once the variants exist. */
  scheduleLive?: boolean;
  scheduleTracked?: boolean;
  /** Same resolution, for a vehicle we can name but not place — see StatusEvidence.unplaced. */
  scheduleUnplaced?: boolean;
  shapeDetails: Map<string, ShapeDetail> | null;
  trackerShapeIds: Set<string>;
  unplacedShapeIds: Set<string>;
  variants: Variant[];
};

export function RouteRow({
  route,
  schedule,
  scheduleLive = false,
  scheduleUnplaced = false,
  scheduleTracked = false,
  checked,
  loaded,
  expanded,
  variants,
  liveShapeIds,
  unplacedShapeIds,
  trackerShapeIds,
  now,
  disruptions,
  shapeDetails,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  const { shortName, longName } = route;
  // Expanding scrolls the row into view: the variants render BELOW it, so a row near the foot of the
  // list would otherwise open off-screen. It also fires on MOUNT with expanded already true, which is
  // what makes an information-panel route badge (app/components/IconBadge.tsx) land somewhere visible —
  // the mode section it opens mounts the row for the first time, usually well down a list the user
  // hasn't scrolled. "nearest" so an already-visible row doesn't move.
  const rowRef = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (expanded) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [expanded]);

  // Steps with the row's own text: 14px text keeps the lg badge, 12px keeps md.
  const iconSize = useRowIconSize();

  const name = getName(route.type, longName ?? shortName);

  // No variants → nothing to expand or select, so the row is inert: no checkbox, and the header button
  // is disabled (no hover/pointer).
  //
  // "NOT LOADED YET" IS NOT "NONE". A route's variants are fetched when its row is opened, so a row
  // that has never been opened has none — and disabling it on that basis would make it unopenable, and
  // so unloadable. `loaded` says whether the answer is in; until it is, the row stays live. A route the
  // feed genuinely gives no shapes is inert as before, one fetch later.
  const hasVariants = variants.length > 0 || !loaded;
  // The whole ROUTE is stale: every path it has comes from an archived feed, so the current one runs
  // none of them. That is a route the network has dropped — the City Circle disappearing from the metro
  // feed, rather than a variant being reissued under a new id. One current variant and the route is
  // current, which is the same rule a variant applies to its own shapes one level down.
  //
  // At least one variant, because `[].every()` is TRUE: a row whose shapes have not been fetched has
  // no variants, and the empty set vacuously satisfies "every one of them is archived". Every route
  // in the list therefore rendered greyed out until it was opened — styled as a route the network had
  // dropped, when all it was was unasked for.
  const archived =
    variants.length > 0 && variants.every((variant) => variant.archived);

  return (
    <li ref={rowRef}>
      {/* The button fills the whole visual row (full width + px-2 + hover fill) so its clickable area
          matches the fill exactly — no dead strip in the padding. The checkbox is overlaid on the button's
          leading slot rather than being a sibling that shrinks the button. relative wrapper scopes the
          overlay to the row (not the expanded variants below). One list row tall (--list-row-h) + py-1/compact:py-0.5. */}
      <div className="relative">
        <button
          className={cn(
            // Disabled (no variants) dims to match disabled IconButtons.
            "group flex min-h-(--list-row-h) w-full items-center gap-2 rounded px-2 py-1 text-left compact:py-0.5 disabled:cursor-not-allowed disabled:opacity-30",
            hasVariants && "cursor-pointer hover:bg-hover",
          )}
          disabled={!hasVariants}
          onClick={onToggleExpanded}
          type="button"
        >
          {/* Leading slot the checkbox overlays (variant-less rows keep it as a spacer so content lines up). */}
          <span aria-hidden className="size-5 shrink-0 compact:size-4" />
          <span className="flex min-w-0 flex-1 items-center gap-1">
            <RouteIcon route={route} showNightRoute size={iconSize} />
            <Marquee
              className={cn(
                "w-0 flex-1 font-semibold text-sm compact:text-xs",
                archived && "text-ptv-mid-grey",
              )}
            >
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
                {/* The variants when they are held — they carry the full timetable, so the dot is
                    exact — and the route's schedule summary until then. That is what the row shows
                    for as long as it has never been opened, which for most of the list is forever;
                    before the summary existed it showed no dot at all, which read as "nothing is
                    running" across the whole network. The two can disagree only where a route's
                    service has a gap; see RouteSchedule. */}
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
                      : routeScheduleStatus(
                          schedule,
                          scheduleLive,
                          scheduleTracked,
                          scheduleUnplaced,
                          now,
                        )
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
