import {
    Disruption,
    DisruptionCause,
    DisruptionEffect,
} from "@/types/disruptions";
import { Route } from "@/types/gtfs";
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
import { StationBadge } from "../components/StationBadge";
import { groupKey } from "../filters/groups";
import {
    causeLabel,
    compareDisruptions,
    effectLabel,
    isDisruptionActive,
} from "../lib/disruptions";
import { orderIcons } from "../lib/icon-order";
import { BOX, RouteIcon, SIZES, useRowIconSize } from "../route-icon";
import { dateTimeShort, disruptionWindow } from "./format";

// Match Connections' icon grid exactly: cells packed by auto-fill, gap-1, at whichever badge size the
// density switch is asking for. Both of these used to be module constants pinned to "sm" — see the note
// in Connections.

// Parent-station stop ids are namespaced ("vic:rail:ESD"); a plain numeric id is a bus/tram stop with no
// station code. Both feeds use this convention — GTFS-R natively, and PTV via getStopIdsByPtvId's collapse.
const RAIL_STATION_PREFIX = "vic:rail:";

// How many lines of an expanded disruption's description to show before the "Show more" toggle.
const DETAIL_LINES = 4;

// Body text clamped to `lines`, with a Show more/less toggle when it overflows. The toggle only appears
// once we've measured that the clamped text is actually cut off.
function ClampText({ text, lines }: { lines: number; text: string }) {
  const [expanded, setExpanded] = React.useState(false);
  const [overflows, setOverflows] = React.useState(false);
  const ref = React.useRef<HTMLParagraphElement>(null);
  React.useLayoutEffect(() => {
    const el = ref.current;
    // Only measure while clamped (expanded removes the clamp, so it'd always read "fits").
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

// Effect (WHAT) → glyph. Titled with effectLabel for the tooltip.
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

// Cause / type (WHY) → glyph. Titled with causeLabel.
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

// One disruption: header, the effect / cause / start / end chips, the affected route/station icons
// (Connections-style grid), and the description (clamped, Show more/less) + more-info link.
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
  // Is it affecting services right now, or only scheduled to? Drives the badge colour — the alert colour
  // is reserved for what's happening now, matching the Hatch banner above the list.
  const active = isDisruptionActive(disruption);
  const affectedSize = useRowIconSize("sm");
  const cellWidth = Math.ceil(BOX.width * SIZES[affectedSize]);

  // One badge per REAL route. Melbourne reissues a single bus route under several dataset partitions, so
  // "200 Bulleen - City" is three route_ids (14/17/33-200-aus-1) and Geelong's 53 is four — a disruption
  // naming one names them all, which drew four identical "53" badges. They aren't variants; they're the
  // same service split across feed partitions, so `groupKey` (feed + short + long name) is exactly the
  // right collapse: it's what the filter list already uses to show them as one row, and it never merges
  // two genuinely different routes, since regional towns reuse bare numbers. Removes 163 of 620 badges.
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
  // Only STATIONS get a badge. `stopIds` also carries bus and tram stops (the PTV source names them for
  // stop closures/relocations), but those have no station code — the badge would read "3276", the raw
  // GTFS stop_id. They stay in stopIds so the disruption still attaches to the stop; the affected grid
  // just has nothing meaningful to draw for them, and the title already names the stop.
  const stations = stopIds.filter((id) => id.startsWith(RAIL_STATION_PREFIX));
  // Grouped by mode, stations leading their group — the same order the stop panel's Connections grid
  // uses, so an interchange reads the same in both places. See orderIcons.
  const affected = orderIcons(routes, stations).map((entry) =>
    entry.kind === "station" ? (
      <StationBadge
        key={`s:${entry.stopId}`}
        size={affectedSize}
        stopId={entry.stopId}
      />
    ) : (
      <RouteIcon
        key={`r:${entry.route.route_id}`}
        route={entry.route}
        size={affectedSize}
      />
    ),
  );

  return (
    <div className="flex flex-col gap-1.5">
      {/* The effect leads the heading rather than sitting in the chip row below: it's the one thing worth
          knowing before reading the title, and its colour carries the active/upcoming state at a glance —
          the alert colour only ever means "happening now". `label` keeps the effect's wording available on
          hover / to screen readers, which is what the removed chip used to provide. items-start so the
          glyph tracks the first line of a heading that wraps (most PTV titles do). */}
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
        {/* PTV's own finer-grained category ("Planned Works", "Planned Closure", …), absent from GTFS-R.
            No status chip: the heading glyph's colour already says active vs upcoming. No source chip
            either — which feed an item came from is our plumbing, not something a rider needs. */}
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

// The disruptions for the current selection, in display order: active ones first, then upcoming, newest
// first within each group (see compareDisruptions). Each is a card. `routeMap` resolves the affected
// route icons.
export function Disruptions({
  items,
  routeMap = null,
}: {
  items: Disruption[];
  routeMap?: Map<string, Route> | null;
}) {
  // Active first, then upcoming, newest first within each group — the same order the index already puts
  // them in, re-applied here so a caller passing an unsorted list still gets it.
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
