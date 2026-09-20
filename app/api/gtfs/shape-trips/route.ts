export const dynamic = "force-dynamic";

import { getShapeTrips } from "@/app/api/util";
import { requestedAt } from "@/app/api/debug-time";

export async function GET(request: Request) {
  // `shape_id` accepts a comma-separated list — a merged variant selects several shapes at once, whose
  // combined trips form one services list.
  const shapeId = new URL(request.url).searchParams.get("shape_id");
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      headers: { "Content-Type": "application/json" },
    });
  if (!shapeId) return json([]);
  const ids = shapeId.split(",").filter(Boolean);
  return json(
    getShapeTrips(ids.length > 1 ? ids : ids[0], {
      now: requestedAt(request),
    }),
  );
}
