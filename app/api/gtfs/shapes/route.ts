export const dynamic = "force-dynamic";

import {
  getAllShapesData,
  getMainShapesData,
  getShapeByIdData,
  getShapesByIdsData,
} from "@/app/api/util";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("main_only") === "true") return getMainShapesData();
  const shapeId = searchParams.get("shape_id");
  if (shapeId) return getShapeByIdData(decodeURIComponent(shapeId));
  return getAllShapesData();
}

// Batch geometry lookup for many shape_ids (live vehicles' variants). POST so a
// few hundred ids don't blow past URL-length limits as a GET.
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
