export const dynamic = "force-dynamic";

import { archiveCoverage } from "@/app/api/archive-store";

// What the time-travel picker is allowed to ask for: the span the tram archive actually holds.
//
// Shipped rather than assumed, because the archive is a rolling capture with no fixed retention — it
// starts when the archiver first ran and ends at the last block it wrote, which is a few minutes ago on
// a healthy box and days ago on one where it died. A picker that let you choose outside that would just
// return empty snapshots and look broken.
export async function GET() {
  const coverage = archiveCoverage();
  return Response.json(coverage ?? { from: null, to: null }, {
    headers: { "Cache-Control": "no-store" },
  });
}
