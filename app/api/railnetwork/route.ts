import { promisify } from "util";
import zlib from "zlib";
import { getRailNetwork } from "../osmrail";

const gzip = promisify(zlib.gzip);

// Victorian rail network as drawable GeoJSON geometry, sourced from OSM.
// One LineString per way; service tracks (sidings, yards) are included for
// visual fidelity but flagged so the renderer can style them differently.
export async function GET() {
  const tracks = await getRailNetwork();

  const features = tracks.ways
    .map((way) => {
      const coords: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coords.push([node.lon, node.lat]); // GeoJSON: [lng, lat]
      }
      if (coords.length < 2) return null;
      return {
        type: "Feature" as const,
        properties: { service: way.service ?? null },
        geometry: { type: "LineString" as const, coordinates: coords },
      };
    })
    .filter(Boolean);

  const body = await gzip(JSON.stringify({ type: "FeatureCollection", features }));
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
