export const dynamic = "force-dynamic";

import { getShapeTrips } from "@/app/api/util";

export async function GET(request: Request) {
  const shapeId = new URL(request.url).searchParams.get("shape_id");
  const json = (v: unknown) =>
    new Response(JSON.stringify(v), {
      headers: { "Content-Type": "application/json" },
    });
  if (!shapeId) return json([]);
  return json(getShapeTrips(shapeId));
}
