export const dynamic = "force-dynamic";

import {
  getAllShapesData,
  getShapeByIdData,
  getShapesByIdsData,
} from "@/app/api/util";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const shapeId = searchParams.get("shape_id");
  if (shapeId) return getShapeByIdData(decodeURIComponent(shapeId));
  return getAllShapesData();
}

// POST so a few hundred shape_ids don't exceed URL-length limits.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    shape_ids?: unknown;
  } | null;
  const ids = Array.isArray(body?.shape_ids)
    ? body.shape_ids.filter(
        (x): x is string => typeof x === "string" && x.length > 0,
      )
    : [];
  return getShapesByIdsData(ids);
}
