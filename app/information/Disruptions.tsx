import type { Route } from "@/types/route";
import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
} from "@/types/disruptions";
import {
  Route as _Route,
  Accessibility,
  CalendarArrowDown,
  CalendarArrowUp,
  CircleQuestionMark,
  CircleX,
  ClockAlert,
  ClockArrowDown,
  ClockArrowUp,
  CloudSunRain,
  Construction,
  CornerUpRight,
  Cross,
  ExternalLink,
  GlobeX,
  Info,
  LucideIcon,
  Megaphone,
  Parasol,
  RefreshCw,
  Siren,
  TrafficCone,
  Users,
  Wrench,
} from "lucide-react";
import React from "react";
import { Chip } from "../components/Chip";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { Section } from "../components/Section";
import { IconBadge } from "../components/IconBadge";
import { groupKey } from "../filters/groups";
import {
  causeLabel,
  compareDisruptions,
  effectLabel,
  isDisruptionActive,
} from "../lib/disruptions";
import { iconKey, orderIcons } from "../lib/icon-order";
import { BOX, SIZES, useRowIconSize } from "../components/RouteIcon";
import { dateTimeShort, disruptionWindow } from "./format";

// Parent-station stop ids are namespaced ("vic:rail:ESD"); a plain numeric id is a bus/tram stop. Both
// feeds follow this: GTFS-R natively, PTV via getStopIdsByPtvId's collapse.
const RAIL_STATION_PREFIX = "vic:rail:";

// Description lines shown before the "Show more" toggle.
const DETAIL_LINES = 4;

// The toggle appears only once the clamped text is measured as cut off.
function ClampText({ text, lines }: { lines: number; text: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const [overflows, setOverflows] = React.useState(false);
  const ref = React.useRef<HTMLParagraphElement>(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    // Only while clamped: expanded removes the clamp, so it would always read "fits".
    if (el && !expanded) setOverflows(el.scrollHeight > el.clientHeight + 1);
  }, [text, lines, expanded]);
  return (
    <>
      <p
        className="text-xs text-subheading"
        ref={ref}
        style={
          expanded
            ? undefined
            : {
                display: "-webkit-box",
                WebkitLineClamp: lines,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }
        }
      >
        {text}
      </p>
      {overflows && (
        <button
          className="self-start text-[11px] text-accent hover:underline"
          onClick={() => setExpanded((e) => !e)}
          type="button"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

// Effect (what) → glyph, titled with effectLabel.
const EFFECT_ICON: Record<DisruptionEffect, LucideIcon> = {
  NO_SERVICE: CircleX,
  REDUCED_SERVICE: ClockArrowDown,
  SIGNIFICANT_DELAYS: ClockAlert,
  DETOUR: CornerUpRight,
  ADDITIONAL_SERVICE: ClockArrowUp,
  MODIFIED_SERVICE: RefreshCw,
  STOP_MOVED: _Route,
  ACCESSIBILITY_ISSUE: Accessibility,
  OTHER: Info,
};

// Cause / type (why) → glyph, titled with causeLabel.
const CAUSE_ICON: Record<DisruptionCause, LucideIcon> = {
  ACCIDENT: TrafficCone,
  CONSTRUCTION: Construction,
  DEMONSTRATION: Megaphone,
  HOLIDAY: Parasol,
  MAINTENANCE: Wrench,
  MEDICAL_EMERGENCY: Cross,
  OTHER_CAUSE: CircleQuestionMark,
  POLICE_ACTIVITY: Siren,
  STRIKE: Users,
  TECHNICAL_PROBLEM: GlobeX,
  WEATHER: CloudSunRain,
};

function DisruptionCard({
  disruption,
  routeMap,
}: {
  disruption: Disruption;
  routeMap: Map<string, Route> | null;
}) {
  const {
    effect,
    cause,
    header,
    description,
    url,
    activePeriods,
    routeIds,
    stopIds,
    category,
  } = disruption;

  const period = disruptionWindow(activePeriods);
  // The alert colour is reserved for what's happening now, matching the Hatch banner above the list.
  const active = isDisruptionActive(disruption);
  const affectedSize = useRowIconSize("sm");
  const cellWidth = Math.ceil(BOX.width * SIZES[affectedSize]);

  // One badge per real route: Melbourne reissues one bus route under several dataset partitions ("200
  // Bulleen - City" is three route_ids, Geelong's 53 four), which drew four identical "53" badges.
  // `groupKey` is the filter list's collapse and never merges different routes. Removes 163 of 620 badges.
  const seenGroups = new Set<string>();
  const routes = routeIds
    .map((id) => routeMap?.get(id))
    .filter((route): route is Route => !!route)
    .filter((route) => {
      const key = groupKey(route, routeMap);
      if (seenGroups.has(key)) return false;
      seenGroups.add(key);
      return true;
    });
  // Only stations get a badge. `stopIds` also carries bus and tram stops (PTV names them for closures and
  // relocations), whose badge would read the raw stop_id ("3276"); the title already names the stop.
  const stations = stopIds.filter((id) => id.startsWith(RAIL_STATION_PREFIX));
  // Grouped by mode, stations leading, as in the stop panel's Connections grid (see orderIcons).
  const affected = orderIcons(routes, stations).map((entry) => (
    <IconBadge entry={entry} key={iconKey(entry)} size={affectedSize} />
  ));

  return (
    <div className="flex flex-col gap-1.5">
      {/* The effect leads the heading: it's the one thing worth knowing before the title, and its
          colour carries active/upcoming at a glance. `label` keeps the wording for hover and screen
          readers. items-start so the glyph tracks the first line of a wrapping heading (most PTV titles
          wrap). */}
      <div className="flex items-start gap-1.5">
        <Icon
          className={active ? "text-alert-disruption" : "text-ptv-mid-grey"}
          icon={EFFECT_ICON[effect]}
          label={effectLabel(effect)}
        />
        <span className="min-w-0 flex-1 text-heading compact:text-sm font-semibold">
          {header}
        </span>
      </div>
      <div className="flex min-h-4 items-center gap-2 text-sm flex-wrap compact:text-xs">
        {cause && (
          <Chip icon={CAUSE_ICON[cause]} title="Cause">
            {causeLabel(cause)}
          </Chip>
        )}
        {period?.start != null && (
          <Chip icon={CalendarArrowUp} title="Start">
            {dateTimeShort(period.start)}
          </Chip>
        )}
        {period?.end != null && (
          <Chip icon={CalendarArrowDown} title="End">
            {dateTimeShort(period.end)}
          </Chip>
        )}
        {/* PTV's finer-grained category ("Planned Works", "Planned Closure", …), absent from GTFS-R. No
            status chip (the heading glyph's colour says it) and no source chip (which feed is our
            plumbing). */}
        {category && (
          <Chip icon={Info} title="Category">
            {category}
          </Chip>
        )}
      </div>
      <Section>
        <Heading>Affected</Heading>
        {affected.length > 0 && (
          <div
            className="grid gap-1 overflow-y-auto overflow-x-hidden"
            style={{
              gridTemplateColumns: `repeat(auto-fill, minmax(${cellWidth}px, 1fr))`,
            }}
          >
            {affected}
          </div>
        )}
      </Section>
      <Section>
        <Heading>Details</Heading>
        <div className="flex flex-col gap-1">
          {description && description !== header && (
            <ClampText lines={DETAIL_LINES} text={description} />
          )}
          {url && (
            <a
              className="inline-flex w-fit items-center gap-1 text-[11px] underline"
              href={url}
              rel="noopener noreferrer"
              target="_blank"
            >
              More info
              <Icon icon={ExternalLink} />
            </a>
          )}
        </div>
      </Section>
    </div>
  );
}

// Active first, then upcoming, newest first within each (see compareDisruptions). `routeMap` resolves the
// affected route icons.
export function Disruptions({
  items,
  routeMap = null,
}: {
  items: Disruption[];
  routeMap?: Map<string, Route> | null;
}) {
  // The index already sorts this way; re-applied so an unsorted list still comes out right.
  const sorted = React.useMemo(
    () => [...items].sort((a, b) => compareDisruptions(a, b)),
    [items],
  );
  if (sorted.length === 0) return null;
  return (
    <div className="flex flex-col gap-4">
      {sorted.map((d) => (
        <DisruptionCard disruption={d} key={d.id} routeMap={routeMap} />
      ))}
    </div>
  );
}
