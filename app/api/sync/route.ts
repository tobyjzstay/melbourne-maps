export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import type { RouteId } from "@/generated/route-ids";
import type {
  RoutesPatch,
  SyncResponse,
  SyncSectionName,
  SyncSections,
} from "@/types/sync";
import { parseIncrementality } from "@/app/lib/incrementality";
import { transit_realtime } from "gtfs-realtime-bindings";
import { stateAt, syncBatch } from "./sections";

const { Incrementality } = transit_realtime.FeedHeader;

// The metadata the app keeps current, in one request.
//
//   GET /api/sync                                      → every section, whole
//   GET /api/sync?have=alerts:1770000000000,routes:…    → only what has moved since those instants
//   GET /api/sync?have=…&incrementality=1              → and patch what can be patched
//
// `have` is the client's cursor per section: the instant that section's data last CHANGED, as the
// server reported it. `incrementality` is a preference, not an instruction — a section is patched only when
// the server still holds the state that cursor names (see HISTORY), and sent whole otherwise, so a
// client that has been away is corrected rather than left patching something that is not there.
//
// It replaced an endpoint per source, each re-sending everything on every tick: the service alerts
// alone were 211 KB (uncompressed, unconditional) once a minute for data that changes a few times a
// day.

/** Which routes joined or left between two states. */
function routesPatch(
  before: SyncSections["routes"],
  after: SyncSections["routes"],
): RoutesPatch {
  const diff = (was: RouteId[], now: RouteId[]) => {
    const previous = new Set<string>(was);
    const current = new Set<string>(now);
    return {
      added: now.filter((id) => !previous.has(id)),
      removed: was.filter((id) => !current.has(id)),
    };
  };
  return {
    gtfsr: diff(before.gtfsr, after.gtfsr),
    tracker: diff(before.tracker, after.tracker),
  };
}

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const incrementality = parseIncrementality(searchParams.get("incrementality"));
  const have = new Map<string, number>(
    (searchParams.get("have") ?? "")
      .split(",")
      .map((pair) => pair.trim())
      .filter(Boolean)
      .flatMap((pair) => {
        const at = pair.lastIndexOf(":");
        const since = Number(pair.slice(at + 1));
        return at < 0 || !Number.isFinite(since)
          ? []
          : [[pair.slice(0, at), since] as const];
      }),
  );

  // One held batch answers every request inside its window — see syncBatch. `builtAt` goes on the
  // wire so the client can ask again exactly when it expires rather than on a beat of its own.
  const { sections: built, timestamp: builtAt } = await syncBatch();

  const since = {} as Record<SyncSectionName, number>;
  const sections: SyncResponse["sections"] = {};
  const notes: string[] = [];
  for (const [name, section] of built) {
    since[name] = section.changedAt;
    const cursor = have.get(name);
    if (cursor === section.changedAt) continue; // already current

    // Patch only where there is something to patch WITH — the state the cursor names, still held —
    // and only for a section that has a patch shape at all.
    const previous =
      incrementality === Incrementality.DIFFERENTIAL && cursor != null
        ? stateAt(name, cursor)
        : undefined;
    if (name === "routes" && previous) {
      sections.routes = {
        incrementality: Incrementality.DIFFERENTIAL,
        patch: routesPatch(
          previous.data as SyncSections["routes"],
          section.data as SyncSections["routes"],
        ),
      };
      notes.push("routes~diff");
      continue;
    }
    // The cast is the price of a heterogeneous registry: each builder's type is checked where it is
    // declared (see BUILDERS), and the key and value here come from the same entry.
    (sections as Record<string, unknown>)[name] = {
      incrementality: Incrementality.FULL_DATASET,
      data: section.data,
    };
    notes.push(`${name}~full`);
  }

  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    notes.length ? `(${notes.join(" ")})` : "(nothing new)",
  );
  return gzipJson({ sections, since, timestamp: builtAt } satisfies SyncResponse);
}
