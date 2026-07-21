export const dynamic = "force-dynamic";

import { getAllShapesData, getMainShapesData, getShapeByIdData } from "@/app/api/util";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("main_only") === "true") return getMainShapesData();
  const shapeId = searchParams.get("shape_id");
  if (shapeId) return getShapeByIdData(decodeURIComponent(shapeId));
  return getAllShapesData();
}
