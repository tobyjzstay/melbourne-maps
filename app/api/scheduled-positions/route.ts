export const dynamic = "force-dynamic";

import { getScheduledPositions } from "@/app/api/scheduled-positions";
import { gzipJson } from "@/app/api/util";

// Where every non-tram vehicle should be, from its timetable and GTFS-R's published delay. Gzipped: one
// row per vehicle, ~900 of them.
export async function GET() {
  return gzipJson(await getScheduledPositions());
}
