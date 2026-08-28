import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
} from "@/types/disruptions";
import { Route, RouteType } from "@/types/gtfs";
import {
  Route as _Route,
  Accessibility,
  CalendarArrowDown,
  CalendarArrowUp,
  CircleQuestionMark,
  CircleX,
  ClockAlert,
  CircleDot,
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
  RadioTower,
  RefreshCw,
  Rss,
  Siren,
  TrafficCone,
  Users,
  Wrench,
} from "lucide-react";
import React from "react";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { InfoChip } from "../components/InfoChip";
import { Section } from "../components/Section";
import {
  causeLabel,
  compareDisruptions,
  effectLabel,
  isDisruptionActive,
} from "../lib/disruptions";
import { stationCode } from "../lib/rail-stations";
import { BOX, RouteIcon, SIZES } from "../route-icon";
import { dateTimeShort, disruptionWindow } from "./format";

// Match Connections' icon grid exactly: fixed-width cells packed by auto-fill, gap-1.
const AFFECTED_SIZE = "sm";
const CELL_WIDTH = Math.ceil(BOX.width * SIZES[AFFECTED_SIZE]);

// How many lines of an expanded disruption's description to show before the "Show more" toggle.
const DETAIL_LINES = 4;

// Body text clamped to `lines`, with a Show more/less toggle when it overflows. The toggle only appears
// once we've measured that the clamped text is actually cut off.
function ClampText({ text, lines }: { text: string; lines: number }) {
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
        ref={ref}
        className="text-xs text-subheading"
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
          type="button"
          onClick={() => setExpanded((e) => !e)}
          className="self-start text-[11px] text-accent hover:underline"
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
    source,
    status,
    category,
  } = disruption;

  const period = disruptionWindow(activePeriods);
  // Is it affecting services right now, or only scheduled to? Drives the badge colour — the alert colour
  // is reserved for what's happening now, matching the Hatch banner above the list.
  const active = isDisruptionActive(disruption);

  const affected: React.ReactNode[] = [];
  for (const id of routeIds) {
    const route = routeMap?.get(id);
    if (route)
      affected.push(
        <RouteIcon key={`r:${id}`} route={route} size={AFFECTED_SIZE} />,
      );
  }
  for (const id of stopIds)
    affected.push(
      <RouteIcon
        key={`s:${id}`}
        routeType={RouteType.UrbanRail}
        code={stationCode(id)}
        size={AFFECTED_SIZE}
      />,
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
          icon={EFFECT_ICON[effect]}
          label={effectLabel(effect)}
          className={active ? "text-alert-disruption" : "text-ptv-mid-grey"}
        />
        <span className="min-w-0 flex-1 text-heading md:text-sm font-semibold">
          {header}
        </span>
      </div>
      <div className="flex min-h-4 items-center gap-2 text-sm flex-wrap md:text-xs">
        {cause && (
          <InfoChip icon={CAUSE_ICON[cause]} title="Cause">
            {causeLabel(cause)}
          </InfoChip>
        )}
        {period?.start != null && (
          <InfoChip icon={CalendarArrowUp} title="Start">
            {dateTimeShort(period.start)}
          </InfoChip>
        )}
        {period?.end != null && (
          <InfoChip icon={CalendarArrowDown} title="End">
            {dateTimeShort(period.end)}
          </InfoChip>
        )}
        {/* PTV-only fields: its live/upcoming flag and its own finer-grained category, both absent from
            GTFS-R. The effect now leads the heading as a badge, so the chip row is cause + timing only.
            PTV's raw status value is "Planned", but it's shown as "Upcoming" to match the hatch: here it
            means "hasn't started", whereas everywhere else in Victorian transport "planned" means planned
            WORKS — which is what the Category chip beside it actually reports. */}
        {status && (
          <InfoChip icon={CircleDot} title="Status">
            {status === "Current" ? "Now" : "Upcoming"}
          </InfoChip>
        )}
        {category && (
          <InfoChip icon={Info} title="Category">
            {category}
          </InfoChip>
        )}
        {/* Which feed this came from. The two sources are unioned without deduping (they share no id and
            aren't one-to-one — see app/api/gtfs/servicealerts/ptv.ts), so the same works package can
            appear twice with different wording; this is what tells them apart. */}
        <InfoChip
          icon={source === "ptv" ? Rss : RadioTower}
          title="Source"
        >
          {source === "ptv" ? "PTV" : "GTFS-R"}
        </InfoChip>
      </div>
      <Section>
        <Heading>Affected</Heading>
        {affected.length > 0 && (
          <div
            className="grid gap-1 overflow-y-auto overflow-x-hidden"
            style={{
              gridTemplateColumns: `repeat(auto-fill, minmax(${CELL_WIDTH}px, 1fr))`,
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
            <ClampText text={description} lines={DETAIL_LINES} />
          )}
          {url && (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex w-fit items-center gap-1 text-[11px] underline"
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
        <DisruptionCard key={d.id} disruption={d} routeMap={routeMap} />
      ))}
    </div>
  );
}
