import { LatLng } from "@/types/tramtracks";
import { findRoute } from "../tramgraph";

function parseLatLng(value: string | null): LatLng | null {
  if (!value) return null;
  const [lat, lng] = value.split(",").map(Number);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
  return { lat, lng };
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
