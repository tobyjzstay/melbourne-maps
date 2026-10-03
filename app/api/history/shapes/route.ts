export const dynamic = "force-dynamic";

import { droppedShapes } from "@/app/api/gtfs-layers";
import { gzipJson } from "@/app/api/util";

// Route geometry the current GTFS feed has stopped drawing, from the layered store.
//
//   GET /api/history/shapes             → every mode
//   GET /api/history/shapes?feeds=0,400 → only those modes' geometry
//   GET /api/history/shapes?index=1     → every mode, WITHOUT geometry
//
// The index exists so the filter list can show every archived variant there is, including modes whose
// box has never been ticked, without downloading the network's history of geometry to do it: 60 KB
// gzipped against 5.2 MB for the same thing with the paths attached, which are 21.5 of its 22 MB. What
// the list needs is a variant's route, headsign, direction and grouping key; what the map needs is the
// path, and the map only draws modes that are on.
//
// Every kept feed at once rather than a chosen week: they overlap almost entirely, so their union is
// small and there is nothing for a caller to choose between.
export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  // The index is every mode by construction — narrowing it would defeat its purpose.
  if (params.get("index")) {
    const all = droppedShapes({});
    return gzipJson(
      all
        ? { ...all, geometries: [], shapeIndex: {} }
        : {
            geometries: [],
            shapeIndex: {},
            metadata: {},
            routes: [],
            stops: [],
          },
    );
  }
  const feedsParam = params.get("feeds");
  const payload = droppedShapes({
    feeds: feedsParam
      ? feedsParam
          .split(",")
          .map((feed) => feed.trim())
          .filter(Boolean)
      : undefined,
  });
  return gzipJson(
    payload ?? {
      geometries: [],
      shapeIndex: {},
      metadata: {},
      routes: [],
      stops: [],
    },
  );
}
