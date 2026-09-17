export const dynamic = "force-dynamic";

import { getScheduledPositions } from "@/app/api/scheduled-positions";
import { gzipJson } from "@/app/api/util";

// Where every non-tram vehicle SHOULD be, from its timetable and GTFS-R's published delay. Gzipped like
// the other bulk feeds — it is one row per vehicle and there are ~900 of them.
export async function GET() {
  return gzipJson(await getScheduledPositions());
}
