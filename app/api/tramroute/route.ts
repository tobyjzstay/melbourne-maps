import { Point } from "@/app/lib/geo";
import { findRoute } from "../tramgraph";

function parseLatLng(value: string | null): Point | null {
  if (!value) return null;
  const [latitude, longitude] = value.split(",").map(Number);
  if (Number.isNaN(latitude) || Number.isNaN(longitude)) return null;
  return { latitude, longitude };
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const from = parseLatLng(params.get("from"));
  const to = parseLatLng(params.get("to"));
  if (!from || !to)
    return Response.json(
      { error: "from and to are required as 'lat,lng'" },
      { status: 400 },
    );

  const result = await findRoute(from, to);
  return Response.json(result);
}
