export const dynamic = "force-dynamic";

import { getMarData } from "../mar";

// Melbourne Airport Rail as synthetic routes + per-direction shapes + stops, built
// from OpenStreetMap. The client merges this into the GTFS route/shape maps so it
// renders and behaves like any other mode.
export async function GET() {
  try {
    return Response.json(await getMarData());
  } catch {
    // Overpass unavailable — empty payload; the MAR mode just stays empty.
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
