import { pollForever } from "@/app/lib/poll";
import { getTimestamp } from "@/app/lib/timestamp";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import cache from "memory-cache";
import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
  DisruptionSeverity,
} from "@/types/disruptions";

// GTFS-Realtime Service Alerts — the third GTFS-R feed type (alongside vehicle positions and trip
// updates), carrying disruptions: which routes/stops/modes are affected, the effect (delays, detour, no
// service, …), and human text. Vic OpenData publishes it as a sibling of the vehicle-positions feed
// (…/vehicle-positions → …/service-alerts), reusing the same key. Each mode's URL is taken from its
// PTV_GTFSR_*_SERVICEALERTS_URL env var when set, otherwise derived from the vehicle-positions URL.
// Alerts change slowly, so a plain on-demand fetch with a short cache (no background poller) suffices.
//
// COVERAGE: our OpenData key only authorises the tram and metro alert feeds — the bus and V/Line ones
// answer 403 — so this source sees roughly a tenth of what's actually disrupted. ./ptv.ts adds the PTV
// Timetable API as a second, independent source covering every mode; route.ts serves the union.

const CACHE_KEY = "gtfs:servicealerts";
const CACHE_MS = 60_000;

type FeedConfig = { key: string | undefined; keyHeader: string; url: string };

// Per mode: explicit service-alerts URL env var, the vehicle-positions URL to derive from, key env var.
const FEED_DEFS: [saEnv: string, vpEnv: string, keyEnv: string][] = [
  [
    "PTV_GTFSR_SERVICEALERTS_URL",
    "PTV_GTFSR_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_KEY",
  ],
  [
    "PTV_GTFSR_METRO_SERVICEALERTS_URL",
    "PTV_GTFSR_METRO_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_METRO_KEY",
  ],
  [
    "PTV_GTFSR_BUS_SERVICEALERTS_URL",
    "PTV_GTFSR_BUS_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_BUS_KEY",
  ],
  [
    "PTV_GTFSR_REGIONAL_SERVICEALERTS_URL",
    "PTV_GTFSR_REGIONAL_VEHICLEPOSITIONS_URL",
    "PTV_GTFSR_REGIONAL_KEY",
  ],
];

function getConfigs(): FeedConfig[] {
  const keyHeader = process.env.PTV_GTFSR_KEY_HEADER ?? "KeyID";
  const defaultKey = process.env.PTV_GTFSR_KEY;
  const out: FeedConfig[] = [];
  for (const [saEnv, vpEnv, keyEnv] of FEED_DEFS) {
    const url =
      process.env[saEnv] ??
      process.env[vpEnv]?.replace("vehicle-positions", "service-alerts");
    if (!url) continue;
    out.push({ url, key: process.env[keyEnv] ?? defaultKey, keyHeader });
  }
  return out;
}

function num(value: unknown): number {
  if (value == null) return 0;
  if (typeof value === "object" && "toNumber" in (value as object))
    return (value as { toNumber: () => number }).toNumber();
  return Number(value);
}

// First English translation, else the first of any language.
function text(
  ts: transit_realtime.ITranslatedString | null | undefined,
): string | undefined {
  const translations = ts?.translation;
  if (!translations?.length) return undefined;
  const en = translations.find((t) =>
    t.language?.toLowerCase().startsWith("en"),
  );
  return (en ?? translations[0])?.text ?? undefined;
}

const EFFECT: Record<number, DisruptionEffect> = {
  [transit_realtime.Alert.Effect.NO_SERVICE]: "NO_SERVICE",
  [transit_realtime.Alert.Effect.REDUCED_SERVICE]: "REDUCED_SERVICE",
  [transit_realtime.Alert.Effect.SIGNIFICANT_DELAYS]: "SIGNIFICANT_DELAYS",
  [transit_realtime.Alert.Effect.DETOUR]: "DETOUR",
  [transit_realtime.Alert.Effect.ADDITIONAL_SERVICE]: "ADDITIONAL_SERVICE",
  [transit_realtime.Alert.Effect.MODIFIED_SERVICE]: "MODIFIED_SERVICE",
  [transit_realtime.Alert.Effect.STOP_MOVED]: "STOP_MOVED",
  [transit_realtime.Alert.Effect.ACCESSIBILITY_ISSUE]: "ACCESSIBILITY_ISSUE",
};

const SEVERITY: Record<number, DisruptionSeverity> = {
  [transit_realtime.Alert.SeverityLevel.INFO]: "INFO",
  [transit_realtime.Alert.SeverityLevel.WARNING]: "WARNING",
  [transit_realtime.Alert.SeverityLevel.SEVERE]: "SEVERE",
};

// GTFS Alert.Cause → our DisruptionCause. UNKNOWN_CAUSE is deliberately absent (→ undefined `cause`).
const CAUSE: Record<number, DisruptionCause> = {
  [transit_realtime.Alert.Cause.OTHER_CAUSE]: "OTHER_CAUSE",
  [transit_realtime.Alert.Cause.TECHNICAL_PROBLEM]: "TECHNICAL_PROBLEM",
  [transit_realtime.Alert.Cause.STRIKE]: "STRIKE",
  [transit_realtime.Alert.Cause.DEMONSTRATION]: "DEMONSTRATION",
  [transit_realtime.Alert.Cause.ACCIDENT]: "ACCIDENT",
  [transit_realtime.Alert.Cause.HOLIDAY]: "HOLIDAY",
  [transit_realtime.Alert.Cause.WEATHER]: "WEATHER",
  [transit_realtime.Alert.Cause.MAINTENANCE]: "MAINTENANCE",
  [transit_realtime.Alert.Cause.CONSTRUCTION]: "CONSTRUCTION",
  [transit_realtime.Alert.Cause.POLICE_ACTIVITY]: "POLICE_ACTIVITY",
  [transit_realtime.Alert.Cause.MEDICAL_EMERGENCY]: "MEDICAL_EMERGENCY",
};

function toDisruption(
  id: string,
  alert: transit_realtime.IAlert,
): Disruption | null {
  const header = text(alert.headerText);
  if (!header) return null; // nothing meaningful to show

  const routeIds = new Set<string>();
  const stopIds = new Set<string>();
  const routeTypes = new Set<number>();
  for (const sel of alert.informedEntity ?? []) {
    if (sel.routeId) routeIds.add(sel.routeId);
    if (sel.stopId) stopIds.add(sel.stopId);
    if (sel.trip?.routeId) routeIds.add(sel.trip.routeId);
    if (sel.routeType != null) routeTypes.add(sel.routeType);
  }

  const cause = alert.cause != null ? CAUSE[alert.cause] : undefined;

  return {
    id: `gtfs-r:${id}`,
    source: "gtfs-r",
    effect: (alert.effect != null && EFFECT[alert.effect]) || "OTHER",
    severity:
      (alert.severityLevel != null && SEVERITY[alert.severityLevel]) ||
      "UNKNOWN",
    cause,
    header,
    description: text(alert.descriptionText),
    url: text(alert.url),
    activePeriods: (alert.activePeriod ?? []).map((p) => ({
      start: num(p.start) || undefined,
      end: num(p.end) || undefined,
    })),
    routeIds: [...routeIds],
    stopIds: [...stopIds],
    routeTypes: [...routeTypes],
  };
}

async function build(): Promise<Disruption[]> {
  const byId = new Map<string, Disruption>();
  await Promise.all(
    getConfigs().map(async ({ url, key, keyHeader }) => {
      try {
        const res = await fetch(url, {
          cache: "no-store",
          headers: key ? { [keyHeader]: key } : {},
        });
        if (!res.ok) {
          console.warn(getTimestamp(), "service-alerts", res.status, url);
          return;
        }
        const feed = transit_realtime.FeedMessage.decode(
          new Uint8Array(await res.arrayBuffer()),
        );
        for (const entity of feed.entity ?? []) {
          if (!entity.alert) continue;
          const d = toDisruption(entity.id ?? "", entity.alert);
          if (d && !byId.has(d.id)) byId.set(d.id, d);
        }
      } catch (error) {
        console.error(
          getTimestamp(),
          "service-alerts fetch failed",
          url,
          error,
        );
      }
    }),
  );
  return [...byId.values()];
}

let pending: Promise<Disruption[]> | null = null;

// Every active GTFS-R alert (tram + metro only — see COVERAGE above), cached briefly. Coalesces concurrent callers. Empty when no
// service-alerts feed is configured — the feature is then simply inert.
/** Keep the alert feed current without waiting to be asked — a cold fetch is an upstream round trip
 *  per mode, and the map wants disruptions flagged on the first paint. Cadence is this module's own
 *  CACHE_MS, so a tick lands as its entry expires. */
export function startAlertPolling(): void {
  pollForever("service alerts", CACHE_MS, () => getServiceAlerts(), 4_000);
}

export async function getServiceAlerts(): Promise<Disruption[]> {
  const hit = cache.get(CACHE_KEY) as Disruption[] | null;
  if (hit) return hit;
  if (pending) return pending;
  pending = build()
    .then((list) => {
      cache.put(CACHE_KEY, list, CACHE_MS);
      return list;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}
