export const dynamic = "force-dynamic";

import { archiveCoverage } from "@/app/api/archive-store";

// The span the tram archive actually holds, bounding the time-travel picker. Shipped, not assumed: the
// archive is a rolling capture with no fixed retention, ending days ago where the archiver died.
export async function GET() {
  const coverage = archiveCoverage();
  return Response.json(coverage ?? { from: null, to: null }, {
    headers: { "Cache-Control": "no-store" },
  });
}
