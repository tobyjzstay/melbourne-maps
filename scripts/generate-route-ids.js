import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH } from "@/app/api/gtfs-data";
import { MODES } from "@/app/lib/modes";

const ROUTE_ID_PREFIX = "aus:vic:vic-";
const OUTPUT_PATH = "generated/route-ids.ts";

// Routes are grouped/ordered by mode using the exact order in app/lib/modes.ts —
// the single source of truth. A route's mode is its `feed` (not route_type), so
// SkyBus is ordered separately from ordinary buses. Within a mode, routes sort by
// number. Regenerate (`pnpm run generate:route-ids`) whenever modes.ts changes.
const MODE_ORDER = new Map(MODES.map((m, i) => [m.feed, i]));
const modeRank = (route) => MODE_ORDER.get(route.feed) ?? MODES.length;

async function main() {
  // Read the routes straight from the ingested DB — the `json` column is the exact row shape the
  // /api/gtfs/routes endpoint serves (see getData), so this needs no running dev server.
  const db = new DatabaseSync(DB_PATH, { readOnly: true });
  const routes = db
    .prepare("SELECT json FROM routes")
    .all()
    .map((r) => JSON.parse(r.json));

  routes.sort((a, b) => {
    const ra = modeRank(a);
    const rb = modeRank(b);
    if (ra !== rb) return ra - rb;
    return compareParts(getRouteIdParts(a), getRouteIdParts(b));
  });

  let output = "export const RouteId = {\n";
  let lastFeed = null;
  routes.forEach((route) => {
    if (route.feed !== lastFeed) {
      if (lastFeed !== null) output += `\n`;
      lastFeed = route.feed;
    }
    const key = getRouteIdParts(route).join("_");
    output += `  ROUTE_${key}: "${route.route_id}",\n`;
  });
  output += "} as const;\n";
  output += "\nexport type RouteId = typeof RouteId[keyof typeof RouteId];\n";

  await mkdir(dirname(OUTPUT_PATH), { recursive: true });
  await writeFile(OUTPUT_PATH, output);
}

function getRouteIdParts(route) {
  let parts;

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

function compareParts(a, b) {
  const length = Math.max(a.length, b.length);

  for (let i = 0; i < length; i++) {
    const partA = a[i] ?? "";
    const partB = b[i] ?? "";

    const comparison = partA.localeCompare(partB, undefined, {
      numeric: true,
    });

    if (comparison !== 0) return comparison;
  }

  return 0;
}
main();
