export const dynamic = "force-dynamic";

import { getStopTimeData, getVariantStops } from "@/app/api/util";

export async function GET(request: Request) {
  // `shapes` (comma-separated) → the union of a merged variant's stops; else one trip's stop_times.
  const shapes = new URL(request.url).searchParams.get("shapes");
  if (shapes) {
    const ids = shapes.split(",").filter(Boolean);
    return new Response(JSON.stringify(getVariantStops(ids)), {
      headers: { "Content-Type": "application/json" },
    });
  }
  return getStopTimeData(request);
}
