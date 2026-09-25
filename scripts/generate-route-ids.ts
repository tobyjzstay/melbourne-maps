import { DB_PATH } from "@/app/api/gtfs-data";
import { MODES } from "@/app/lib/modes";
import { RouteType } from "@/types/gtfs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

const ROUTE_ID_PREFIX = "aus:vic:vic-";
const OUTPUT_PATH = "generated/route-ids.ts";

type Route = {
  feed: string;
  route_id: string;
  route_type: number;
};

// Routes are grouped/ordered by mode using the exact order in app/lib/modes.ts —
// the single source of truth. A route's mode is its `feed` (not route_type), so
// SkyBus is ordered separately from ordinary buses. Within a mode, routes sort by
// number. Regenerate (`pnpm run generate:route-ids`) whenever modes.ts changes.
//
// Keyed as string rather than Feed: a feed value read out of the store is whatever the row says, and a
// mode we don't list is ranked last rather than rejected.
const MODE_ORDER = new Map<string, number>(
  MODES.map((mode, index) => [mode.feed, index]),
);
const modeRank = (route: Route): number =>
  MODE_ORDER.get(route.feed) ?? MODES.length;

/** Rail-replacement buses sort to the END of their mode, rather than beside the line they stand in for.
 *
 *  PTV publishes them inside the train feed with a rail-shaped id — `aus:vic:vic-02-ALM-R:` — so by
 *  route number they interleave, ALM then ALM_R then BEG then BEG_R, and the metro block reads as 36
 *  lines rather than 18. They are a different kind of thing: temporary, and only running when the line
 *  is not. app/filters/index.tsx already separates them for the same reason (see isReplacementBus,
 *  which this matches rather than re-deciding). */
const isReplacementBus = (route: Route): boolean =>
  route.route_type === RouteType.ReplacementBus;

/** Mode first (the order in modes.ts), then replacement buses after the lines, then route number — the
 *  order z-index reads back out. */
function byModeThenNumber(routeA: Route, routeB: Route): number {
  const rankA = modeRank(routeA);
  const rankB = modeRank(routeB);
  if (rankA !== rankB) return rankA - rankB;
  const replacementA = Number(isReplacementBus(routeA));
  const replacementB = Number(isReplacementBus(routeB));
  if (replacementA !== replacementB) return replacementA - replacementB;
  return compareParts(getRouteIdParts(routeA), getRouteIdParts(routeB));
}

/** `ROUTE_03_59: "aus:vic:vic-03-59:",` lines, blank-line separated by mode. */
function entries(routes: Route[]): string {
  let output = "";
  let lastFeed: string | null = null;
  for (const route of routes) {
    if (route.feed !== lastFeed) {
      if (lastFeed !== null) output += `\n`;
      lastFeed = route.feed;
    }
    output += `  ROUTE_${getRouteIdParts(route).join("_")}: "${route.route_id}",\n`;
  }
  return output;
}

async function main() {
  // Read the routes straight from the ingested DB — the `json` column is the exact row shape the
  // /api/gtfs/routes endpoint serves (see getData), so this needs no running dev server.
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const current = (
    db.prepare("SELECT json FROM routes").all() as Array<{ json: string }>
  ).map((row) => JSON.parse(row.json) as Route);

  current.sort(byModeThenNumber);

  // Key ORDER is load bearing: z-index reads a route's stacking rank from its position here (see
  // routeZOrder), so the sort above is what keeps marker stacking stable between feeds.
  const output =
    `export const RouteId = {\n${entries(current)}} as const;\n` +
    `\nexport type RouteId = (typeof RouteId)[keyof typeof RouteId];\n`;

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, output);
  console.info(`${OUTPUT_PATH}: ${current.length} routes`);
}

function getRouteIdParts(route: Route): string[] {
  let parts: string[];

  switch (route.route_type) {
    case 0: // Tram
    case 2: // Rail
    case 102: // Long Distance Rail
    case 204: // Regional Coach
    case 400: // Urban Rail
    case 714: // Rail replacement bus — PTV lists these inside the train feed and the ingest retags them
    //         to ReplacementBus, but their ids keep the rail shape ("aus:vic:vic-02-ALM-R:")
    case 900: // Synthetic future rail (SRL/MAR) — see FUTURE_ROUTE_TYPE; ids look like rail
      parts = route.route_id
        .substring(ROUTE_ID_PREFIX.length)
        .replace(/:$/, "")
        .split("-");
      break;
    case 3: // Bus
    case 701: // Regional Bus
      parts = route.route_id.split("-");
      break;
    default:
      throw new Error(
        `Unsupported route_type ${route.route_type} for "${route.route_id}"`,
      );
  }

  return parts.map((part, index) =>
    index === 0 ? part.toUpperCase().padStart(2, "0") : part.toUpperCase(),
  );
}

function compareParts(partsA: string[], partsB: string[]): number {
  const length = Math.max(partsA.length, partsB.length);

  for (let index = 0; index < length; index++) {
    const partA = partsA[index] ?? "";
    const partB = partsB[index] ?? "";

    const comparison = partA.localeCompare(partB, undefined, {
      numeric: true,
    });

    if (comparison !== 0) return comparison;
  }

  return 0;
}

main();
