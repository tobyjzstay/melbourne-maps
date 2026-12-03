import { registerCache } from "@/app/api/memory-report";
import { onFeedChange } from "@/app/api/db";
import { pollForever } from "@/app/lib/poll";
import { processShared } from "@/app/lib/process-shared";
import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
  DisruptionSeverity,
} from "@/types/disruptions";
import { cache } from "@/app/api/shared-cache";
import { getTimestamp } from "@/app/lib/timestamp";
import { ptvConfigured, ptvGet } from "../../ptv";
import {
  getRouteIdsByCode,
  getRouteIdsByNumber,
  getRouteIdSet,
  getStopIdsByPtvId,
} from "../../util";

// PTV Timetable API v3 /v3/disruptions, the second disruption source beside ./feed.ts: our OpenData key
// can't read the bus or V/Line GTFS-R alert feeds (403), so GTFS-R had 31 alerts against this endpoint's
// 232. It also carries an explicit Current/Planned status, a finer disruption_type and a per-disruption
// URL.
//
// Unioned, not merged: no shared identifier (UUIDs vs integers), GTFS-R's `url` is boilerplate, and they
// aren't one-to-one (one disruption here naming routes 1/6/19/58 arrives as three GTFS-R tram alerts). A
// fuzzy route+window+title join would both over-merge and miss duplicates, so each item carries `source`.

const CACHE_KEY = "ptv:disruptions";
const CACHE_MS = 60_000;

type PtvDisruption = {
  description?: string;
  disruption_id: number;
  disruption_status?: string;
  disruption_type?: string;
  from_date?: string | null;
  published_on?: string | null;
  routes?: {
    route_gtfs_id?: string | null;
    route_number?: string | null;
    route_type?: number;
  }[];
  stops?: { stop_id?: number }[];
  title?: string;
  to_date?: string | null;
  url?: string;
};
type PtvDisruptionsResponse = { disruptions?: Record<string, PtvDisruption[]> };

// PTV's categories mix what and why into one string, so each maps to both a GTFS-R effect and cause. The
// cause is only set where the category implies one ("Cancellation" says nothing about why).
const TYPE_MAP: Record<
  string,
  { cause?: DisruptionCause; effect: DisruptionEffect }
> = {
  Cancellation: { effect: "NO_SERVICE" },
  // Not no-service: the commonest type (~73% of the feed), almost entirely car-park and bus-stop closures
  // that leave the service running (a real line closure is "Planned Works"). GTFS-R has no
  // facility-closure effect, so OTHER ("Notice") rather than overstating them.
  "Planned Closure": { effect: "OTHER", cause: "CONSTRUCTION" },
  "Planned Works": { effect: "MODIFIED_SERVICE", cause: "CONSTRUCTION" },
  "Planned Diversion": { effect: "DETOUR", cause: "CONSTRUCTION" },
  "Station detour": { effect: "DETOUR", cause: "CONSTRUCTION" },
  "Timetable/Route Changes": { effect: "MODIFIED_SERVICE" },
  // GTFS-R has only the one delay effect.
  "Minor Delays": { effect: "SIGNIFICANT_DELAYS" },
  "Major Delays": { effect: "SIGNIFICANT_DELAYS" },
  "Incomplete trip": { effect: "REDUCED_SERVICE" },
  "Service Information": { effect: "OTHER" },
  "Other Information": { effect: "OTHER" },
};

// No severity field in this API, so one is inferred from the effect, for sort order only: a live loss of
// service first, other live impacts next, planned or informational last.
const WARNING_EFFECTS = new Set<DisruptionEffect>([
  "REDUCED_SERVICE",
  "SIGNIFICANT_DELAYS",
  "DETOUR",
  "MODIFIED_SERVICE",
  "STOP_MOVED",
  "ACCESSIBILITY_ISSUE",
]);

function severityOf(
  status: string | undefined,
  effect: DisruptionEffect,
): DisruptionSeverity {
  if (status !== "Current") return "INFO";
  if (effect === "NO_SERVICE") return "SEVERE";
  return WARNING_EFFECTS.has(effect) ? "WARNING" : "INFO";
}

/** ISO-8601 (…Z) → epoch seconds, or undefined for null/unparseable. */
function epochSeconds(iso: string | null | undefined): number | undefined {
  if (!iso) return undefined;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : undefined;
}

// For the short_name fallback. PTV: 0=Metro Train, 1=Tram, 2=Bus, 3=V/Line (train + coach), 4=Night Bus.
const PTV_TO_GTFS_ROUTE_TYPES: Record<number, number[]> = {
  0: [400],
  1: [0],
  2: [3, 701],
  3: [2, 102, 204],
  4: [3, 701],
};

// A PTV route reference → our GTFS route_id(s). `route_gtfs_id` is the old-format id and our bus ids come
// from a differently-shaped feed, so three tiers, each returning every match:
//   1. Rebuild the new-format id ("3-006" → "aus:vic:vic-03-6:", "2-ALM" → "aus:vic:vic-02-ALM:") if it
//      exists. Covers 100% of rail and tram references.
//   2. Match a lettered code against the bus route_id's middle segment ("4-G53" → *-G53-*). Without it,
//      Geelong's G53 (short_name "53") landed on Bendigo's B53. Numeric codes carry no region ("4-901"
//      matched Albury's "6-901-vpt-2"), so are excluded.
//   3. Match the route number via getRouteIdsByNumber (see there).
// All matches, because the same public bus route is duplicated across operator feeds (route 200 =
// 14/17/33-200-aus-1) and a disruption affects every copy. 10 of 405 references end up unmatched.
function resolveRouteIds(
  route: {
    route_gtfs_id?: string | null;
    route_number?: string | null;
    route_type?: number;
  },
  routeIdSet: Set<string>,
): string[] {
  const gtfsTypes =
    route.route_type == null
      ? []
      : (PTV_TO_GTFS_ROUTE_TYPES[route.route_type] ?? []);
  const match = /^(\d+)-(.+)$/.exec(route.route_gtfs_id ?? "");
  if (match) {
    const [, mode, code] = match;
    // Old ids zero-pad tram numbers ("006"), ours don't; line codes ("ALM") pass through.
    const unpadded = /^\d+$/.test(code) ? String(Number(code)) : code;
    const candidate = `aus:vic:vic-${mode.padStart(2, "0")}-${unpadded}:`;
    if (routeIdSet.has(candidate)) return [candidate];

    // A bare number is just the route number and matches across regions.
    if (!/^\d+$/.test(code)) {
      const byCode: string[] = [];
      for (const gtfsType of gtfsTypes)
        byCode.push(
          ...(getRouteIdsByCode(gtfsType).get(code.toUpperCase()) ?? []),
        );
      if (byCode.length) return byCode;
    }
  }
  const number = route.route_number?.trim();
  if (!number) return [];
  const out: string[] = [];
  for (const gtfsType of gtfsTypes)
    out.push(...(getRouteIdsByNumber(gtfsType).get(number) ?? []));
  return out;
}

function toDisruption(
  ptv: PtvDisruption,
  routeIdSet: Set<string>,
  stopIdsByPtvId: Map<number, string[]>,
): Disruption | null {
  const header = ptv.title?.trim();
  if (!header) return null; // nothing meaningful to show

  const routeIds = new Set<string>();
  const routeTypes = new Set<number>();
  for (const route of ptv.routes ?? []) {
    for (const id of resolveRouteIds(route, routeIdSet)) routeIds.add(id);
    for (const gtfsType of PTV_TO_GTFS_ROUTE_TYPES[route.route_type ?? -1] ??
      [])
      routeTypes.add(gtfsType);
  }
  // For a station that's all its platforms; the panel queries a platform's own id and its parent_station.
  const stopIds = new Set<string>();
  for (const stop of ptv.stops ?? [])
    for (const id of stopIdsByPtvId.get(stop.stop_id ?? -1) ?? [])
      stopIds.add(id);

  const mapped = TYPE_MAP[ptv.disruption_type ?? ""];
  const effect = mapped?.effect ?? "OTHER";
  const status =
    ptv.disruption_status === "Current" || ptv.disruption_status === "Planned"
      ? ptv.disruption_status
      : undefined;

  const start = epochSeconds(ptv.from_date);
  const end = epochSeconds(ptv.to_date);

  return {
    id: `ptv:${ptv.disruption_id}`,
    source: "ptv",
    effect,
    severity: severityOf(ptv.disruption_status, effect),
    cause: mapped?.cause,
    header,
    description: ptv.description?.trim() || undefined,
    url: ptv.url?.trim() || undefined,
    // Both bounds are optional: an open-ended closure has no `to_date`.
    activePeriods: start == null && end == null ? [] : [{ start, end }],
    // Not last_updated: PTV keeps re-touching long-running notices, which would float years-old bus-stop
    // relocations above a cancellation raised minutes ago.
    publishedAt: epochSeconds(ptv.published_on),
    routeIds: [...routeIds],
    stopIds: [...stopIds],
    routeTypes: [...routeTypes],
    status,
    category: ptv.disruption_type?.trim() || undefined,
  };
}

// The last successful list. Notices change over hours, so a failed poll serves this rather than none.
const lastGood = processShared("ptv-disruptions:v1", "lastGood", () => ({
  at: 0,
  list: [] as Disruption[],
}));
const KEEP_MS = 2 * 60 * 60_000;

async function build(): Promise<Disruption[]> {
  if (!ptvConfigured()) return [];
  try {
    const res = await ptvGet<PtvDisruptionsResponse>("/v3/disruptions");
    // Built once per fetch: each is a cached full-table scan.
    const routeIdSet = getRouteIdSet();
    const stopIdsByPtvId = getStopIdsByPtvId();
    const out: Disruption[] = [];
    // Bucketed by mode ("metro_train", "metro_bus", …); ids are unique across buckets.
    const seen = new Set<string>();
    for (const list of Object.values(res.disruptions ?? {})) {
      for (const ptv of list ?? []) {
        const disruption = toDisruption(ptv, routeIdSet, stopIdsByPtvId);
        if (disruption && !seen.has(disruption.id)) {
          seen.add(disruption.id);
          out.push(disruption);
        }
      }
    }
    lastGood.at = Date.now();
    lastGood.list = out;
    return out;
  } catch (error) {
    const kept = Date.now() - lastGood.at < KEEP_MS;
    console.error(
      getTimestamp(),
      `ptv disruptions fetch failed${kept ? "; serving the last good list" : ""}`,
      (error as Error).message ?? error,
    );
    return kept ? lastGood.list : [];
  }
}

let pending: Promise<Disruption[]> | null = null;

/** Kept warm on the same terms as the GTFS-R half: one warm without the other still leaves a client
 *  waiting on the cold one. */
export function startDisruptionPolling(): void {
  pollForever("ptv disruptions", CACHE_MS, () => getPtvDisruptions(), 5_000);
}

// Empty when the Timetable API isn't configured; GTFS-R then carries the feature alone.
export async function getPtvDisruptions(): Promise<Disruption[]> {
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

// A new feed renumbers trips and shapes, so everything derived from the old one goes.
onFeedChange(() => {
  cache.clear();
});

// Sizes for /api/debug/memory.
registerCache("ptv-disruptions", cache);
