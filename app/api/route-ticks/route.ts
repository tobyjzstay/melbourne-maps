export const dynamic = "force-dynamic";

import { getRouteTicks } from "@/app/api/util";

// Precomputed stop-direction ticks for every rendered polyline — a GeoJSON FeatureCollection of
// points, each with { bearing, color }, projected onto the route geometry server-side (cached).
export async function GET() {
  return getRouteTicks();
}
