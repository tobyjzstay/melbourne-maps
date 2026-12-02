import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
  DisruptionSeverity,
} from "@/types/disruptions";

// Rider-facing label for a GTFS-R alert effect (what is happening to the service).
const EFFECT_LABEL: Record<DisruptionEffect, string> = {
  NO_SERVICE: "No service",
  REDUCED_SERVICE: "Reduced service",
  SIGNIFICANT_DELAYS: "Delays",
  DETOUR: "Detour",
  ADDITIONAL_SERVICE: "Extra service",
  MODIFIED_SERVICE: "Service change",
  STOP_MOVED: "Stop moved",
  ACCESSIBILITY_ISSUE: "Accessibility",
  OTHER: "Notice",
};

export function effectLabel(effect: DisruptionEffect): string {
  return EFFECT_LABEL[effect];
}

// Rider-facing label for a disruption cause (why), in PTV wording. A planned track possession ("planned
// occupation") is "Planned works" (CONSTRUCTION) or "Maintenance".
const CAUSE_LABEL: Record<DisruptionCause, string> = {
  OTHER_CAUSE: "Notice",
  TECHNICAL_PROBLEM: "Technical fault",
  STRIKE: "Industrial action",
  DEMONSTRATION: "Protest",
  ACCIDENT: "Incident",
  HOLIDAY: "Holiday timetable",
  WEATHER: "Weather",
  MAINTENANCE: "Maintenance",
  CONSTRUCTION: "Planned works",
  POLICE_ACTIVITY: "Police activity",
  MEDICAL_EMERGENCY: "Medical emergency",
};

export function causeLabel(
  cause: DisruptionCause | undefined,
): string | undefined {
  return cause ? CAUSE_LABEL[cause] : undefined;
}

// Most severe first.
const SEVERITY_RANK: Record<DisruptionSeverity, number> = {
  SEVERE: 0,
  WARNING: 1,
  INFO: 2,
  UNKNOWN: 3,
};

export function severityRank(severity: DisruptionSeverity): number {
  return SEVERITY_RANK[severity];
}

// Active (affecting services now) vs upcoming: only an active disruption earns the alert colour,
// filter-row icon and map hatch. PTV's own status wins for its items: "Planned" is upcoming even if its
// window has opened, "Current" is live even if closed (~10% of Current carry a passed to_date).
// The UI word is "upcoming", never "planned": across PTV, transport.vic and V/Line, "planned" means
// planned works (vs incident), a different axis.
export function isDisruptionActive(
  disruption: Disruption,
  nowSec: number = Math.floor(Date.now() / 1000),
): boolean {
  if (disruption.status) return disruption.status === "Current";
  if (disruption.activePeriods.length === 0) return true;
  return disruption.activePeriods.some(
    (period) =>
      (period.start == null || period.start <= nowSec) &&
      (period.end == null || nowSec <= period.end),
  );
}

// Zero means the list is entirely upcoming: the caller greys the hatch, drops the filter-row icon and
// labels the count "upcoming".
export function countActiveDisruptions(list: Disruption[]): number {
  const nowSec = Math.floor(Date.now() / 1000);
  let count = 0;
  for (const disruption of list)
    if (isDisruptionActive(disruption, nowSec)) count++;
  return count;
}

// For newest-first ordering. GTFS-R alerts carry no timestamp, so they use the start of their active
// window.
function raisedAt(disruption: Disruption): number {
  if (disruption.publishedAt != null) return disruption.publishedAt;
  const starts = disruption.activePeriods
    .map((period) => period.start)
    .filter((start): start is number => start != null);
  return starts.length ? Math.min(...starts) : 0;
}

// Active first, then upcoming, newest-first within each. Not by severity: most PTV items are low-severity
// facility notices, and severity buried fresh incidents behind years-old standing ones.
export function compareDisruptions(
  a: Disruption,
  b: Disruption,
  nowSec: number = Math.floor(Date.now() / 1000),
): number {
  const activeRank =
    (isDisruptionActive(a, nowSec) ? 0 : 1) -
    (isDisruptionActive(b, nowSec) ? 0 : 1);
  return activeRank || raisedAt(b) - raisedAt(a);
}
