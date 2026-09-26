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

const MODE_ORDER = new Map<string, number>(
  MODES.map((mode, index) => [mode.feed, index]),
);
const modeRank = (route: Route): number =>
  MODE_ORDER.get(route.feed) ?? MODES.length;

const isReplacementBus = (route: Route): boolean =>
  route.route_type === RouteType.ReplacementBus;

async function main() {
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const routes: Route[] = (
    db.prepare("SELECT json FROM routes").all() as Array<{ json: string }>
  ).map((row) => JSON.parse(row.json) as Route);

  routes.sort(compareRoutes);

  const output =
    `export const RouteId = {\n${entries(routes)}} as const;\n` +
    `\nexport type RouteId = (typeof RouteId)[keyof typeof RouteId];\n`;

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, output);
  console.info(`${OUTPUT_PATH}: ${routes.length} routes`);
}

function compareRoutes(routeA: Route, routeB: Route): number {
  const rankA = modeRank(routeA);
  const rankB = modeRank(routeB);
  if (rankA !== rankB) return rankA - rankB;

  const replacementA = Number(isReplacementBus(routeA));
  const replacementB = Number(isReplacementBus(routeB));
  if (replacementA !== replacementB) return replacementA - replacementB;

  return compareParts(getRouteIdParts(routeA), getRouteIdParts(routeB));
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

function getRouteIdParts(route: Route): string[] {
  let parts: string[];

  switch (route.route_type) {
    case 0: // Tram
    case 2: // Rail
    case 102: // Long Distance Rail
    case 204: // Regional Coach
    case 400: // Urban Rail
    case 714: // Rail replacement bus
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

  return parts.map((part, index) => {
    if (index === 0) part = part.padStart(2, "0");
    return part.toUpperCase();
  });
}

main();
