export const dynamic = "force-dynamic";

import { getSrlData } from "../srl";

// Suburban Rail Loop as synthetic routes + per-direction shapes + metadata, built
// from OpenStreetMap construction/proposed ways. The client merges this into the
// GTFS route/shape maps so it renders and behaves like any other mode.
export async function GET() {
  try {
    const payload = await getSrlData();
    return Response.json(payload);
  } catch {
    // Overpass unavailable — return an empty payload; the SRL mode just stays empty.
    return Response.json({
      routes: [],
      g: [],
      s: {},
      m: {},
      stops: [],
      stopsByRoute: {},
    });
  }
}
