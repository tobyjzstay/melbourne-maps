import { pollForever } from "@/app/lib/poll";
import {
  Disruption,
  DisruptionCause,
  DisruptionEffect,
  DisruptionSeverity,
} from "@/types/disruptions";
import cache from "memory-cache";
import { getTimestamp } from "@/app/lib/timestamp";
import { ptvConfigured, ptvGet } from "../../ptv";
import {
  getRouteIdsByCode,
  getRouteIdsByNumber,
  getRouteIdSet,
  getStopIdsByPtvId,
} from "../../util";

// PTV Timetable API v3 /v3/disruptions — the SECOND disruption source, alongside the GTFS-R Service
// Alerts feed in ./feed.ts. It exists because our OpenData key can't read the bus or V/Line GTFS-R alert
// feeds (403), which is most of the network: a live comparison had GTFS-R at 31 alerts (tram + metro
// only) against this endpoint's 232 across every mode. It also carries things GTFS-R doesn't — an
// explicit Current/Planned status, a finer disruption_type, and a real per-disruption article URL.
//
// The two sources are unioned, NOT merged: they share no identifier (GTFS-R entity ids are UUIDs, these
// are integers), the GTFS-R `url` is boilerplate rather than per-disruption, and they don't even
// correspond one-to-one — a single disruption here naming routes 1/6/19/58 arrives as three separate
// GTFS-R tram alerts. Any join would have to be a fuzzy route+window+title match, which would both
// over-merge distinct works packages and miss real duplicates. Each item is tagged with its `source`
// instead, and the UI labels it.

const CACHE_KEY = "ptv:disruptions";
const CACHE_MS = 60_000;

// The endpoint's response: disruptions bucketed by mode, plus the usual v3 `status` envelope.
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

// PTV disruption_type → the GTFS-R effect/cause pair we normalise onto, so both sources render with the
// same chips. PTV's categories mix WHAT and WHY into one string, so each maps to both. The cause is only
// set where the category actually implies one — "Cancellation" says nothing about why.
const TYPE_MAP: Record<
  string,
  { cause?: DisruptionCause; effect: DisruptionEffect }
> = {
  Cancellation: { effect: "NO_SERVICE" },
  // NOT no-service: despite the name this is by far the commonest type (~73% of the feed) and is almost
  // entirely car-park and individual bus-stop closures — facility notices that leave the service running.
  // A genuine line closure is filed under "Planned Works" instead. GTFS-R has no facility-closure effect,
  // so these land on OTHER ("Notice") rather than overstating them.
  "Planned Closure": { effect: "OTHER", cause: "CONSTRUCTION" },
  "Planned Works": { effect: "MODIFIED_SERVICE", cause: "CONSTRUCTION" },
  "Planned Diversion": { effect: "DETOUR", cause: "CONSTRUCTION" },
  "Station detour": { effect: "DETOUR", cause: "CONSTRUCTION" },
  "Timetable/Route Changes": { effect: "MODIFIED_SERVICE" },
  // PTV distinguishes minor from major delays; GTFS-R has only the one delay effect.
  "Minor Delays": { effect: "SIGNIFICANT_DELAYS" },
  "Major Delays": { effect: "SIGNIFICANT_DELAYS" },
  "Incomplete trip": { effect: "REDUCED_SERVICE" },
  "Service Information": { effect: "OTHER" },
  "Other Information": { effect: "OTHER" },
};

// No severity field in this API, so infer one from the mapped effect. Only used for sort order, so it
// just needs to rank sensibly: a live loss of service first, other live service impacts next, and
// everything planned — or merely informational, like a car-park closure — last.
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

// PTV route_type → the GTFS route_types it could be, for the short_name fallback below. PTV numbering is
// 0=Metro Train, 1=Tram, 2=Bus, 3=V/Line (train + coach), 4=Night Bus; ours is the extended GTFS set.
const PTV_TO_GTFS_ROUTE_TYPES: Record<number, number[]> = {
  0: [400],
  1: [0],
  2: [3, 701],
  3: [2, 102, 204],
  4: [3, 701],
};

// A PTV route reference → our GTFS route_id(s). THREE tiers, because `route_gtfs_id` is the OLD-format id
// and our bus ids come from a differently-shaped feed. Each tier returns EVERY match and stops there:
//   1. Rebuild the new-format id from it ("3-006" → "aus:vic:vic-03-6:", "2-ALM" → "aus:vic:vic-02-ALM:")
//      and keep it only if it exists. Exact, and covers 100% of rail and tram references.
//   2. Match the old id's CODE against the bus route_id's middle segment ("4-G53" → *-G53-*), but ONLY
//      for a LETTERED code. Without this tier, tier 3 gets regional buses wrong: PTV's G53 is Geelong's
//      route 53, but its GTFS short_name is the bare "53" — which Bendigo's B53 also has, so a
//      Torquay–Geelong disruption landed on an Eaglehawk–Bendigo route. A NUMERIC code is excluded here
//      because it carries no region: "4-901" (Frankston–Airport SmartBus) matched Albury's
//      "6-901-vpt-2" on segment alone, and "4-695" matched "21-695-F-aus-1", which is route 695F.
//   3. Otherwise match the route NUMBER via getRouteIdsByNumber, which requires the route_id segment to
//      corroborate the short_name — see there for why either field alone mismatches.
// Tiers 2 and 3 deliberately return ALL matches: the same public bus route is duplicated across operator
// feeds (route 200 = 14/17/33-200-aus-1), and a disruption naming it affects every copy — taking the
// first would leave the others looking undisrupted.
// 10 of 405 references end up unmatched: 6 interstate coaches absent from our feed, Geelong's X54
// (no matching GTFS route), and a couple of town buses whose number is in only one of the two fields.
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
    // Tram numbers are zero-padded in the old ids ("006") but not in ours ("6"); line codes ("ALM") pass
    // through untouched.
    const unpadded = /^\d+$/.test(code) ? String(Number(code)) : code;
    const candidate = `aus:vic:vic-${mode.padStart(2, "0")}-${unpadded}:`;
    if (routeIdSet.has(candidate)) return [candidate];

    // Lettered codes only — a bare number here is just the route number and matches across regions.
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
  // A PTV stop id resolves to every GTFS stop carrying it — for a station that's all its platforms, which
  // is what the panel looks up (it queries a platform's own id and its parent_station).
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
    // One window per disruption. Both bounds are optional: an open-ended closure has no `to_date`.
    activePeriods: start == null && end == null ? [] : [{ start, end }],
    // published_on, not last_updated: PTV keeps re-touching long-running notices, so ordering by
    // last_updated would float years-old bus-stop relocations above a cancellation raised minutes ago.
    publishedAt: epochSeconds(ptv.published_on),
    routeIds: [...routeIds],
    stopIds: [...stopIds],
    routeTypes: [...routeTypes],
    status,
    category: ptv.disruption_type?.trim() || undefined,
  };
}

async function build(): Promise<Disruption[]> {
  if (!ptvConfigured()) return [];
  try {
    const res = await ptvGet<PtvDisruptionsResponse>("/v3/disruptions");
    // Built once per fetch and shared across every disruption — each is a cached full-table scan.
    const routeIdSet = getRouteIdSet();
    const stopIdsByPtvId = getStopIdsByPtvId();
    const out: Disruption[] = [];
    // The response buckets by mode ("metro_train", "metro_bus", …); ids are unique across all buckets, so
    // flatten them and dedupe defensively.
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
    return out;
  } catch (error) {
    console.error(getTimestamp(), "ptv disruptions fetch failed", error);
    return [];
  }
}

let pending: Promise<Disruption[]> | null = null;

// Every PTV disruption across all modes, cached briefly. Coalesces concurrent callers. Empty when the
// Timetable API isn't configured — the source is then simply inert, and GTFS-R carries the feature alone.
/** The other half of the disruptions union, kept warm on the same terms as the GTFS-R half — one warm
 *  without the other still leaves a client waiting on the cold one. */
export function startDisruptionPolling(): void {
  pollForever("ptv disruptions", CACHE_MS, () => getPtvDisruptions(), 5_000);
}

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
