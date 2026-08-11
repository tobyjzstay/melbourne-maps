import { gaugeBucket } from "@/app/lib/rail";
import { promisify } from "util";
import zlib from "zlib";
import { getRailNetwork } from "../osmrail";

const gzip = promisify(zlib.gzip);

// Victorian rail network as drawable GeoJSON geometry, sourced from OSM.
// One LineString per way; each carries the fields the client filters on to show a
// single category at a time (gauge bucket, usage), plus `service` so sidings/yards
// can be styled differently.
export async function GET() {
  const tracks = await getRailNetwork();

  const features = tracks.ways
    .map((way) => {
      const coords: [number, number][] = [];
      for (const id of way.nodes) {
        const node = tracks.nodes.get(id);
        if (node) coords.push([node.point.longitude, node.point.latitude]); // GeoJSON: [lng, lat]
      }
      if (coords.length < 2) return null;
      // "existing" for operational rail; otherwise the raw railway tag
      // ("construction"/"proposed") so the client can isolate the future SRL.
      const railway = way.railway ?? "rail";
      const status = railway === "rail" ? "existing" : railway;
      return {
        type: "Feature" as const,
        properties: {
          service: way.service ?? null,
          gauge: gaugeBucket(way.gauge),
          usage: way.usage ?? "",
          status,
          name: way.name ?? "",
        },
        geometry: { type: "LineString" as const, coordinates: coords },
      };
    })
    .filter(Boolean);

  const body = await gzip(
    JSON.stringify({ type: "FeatureCollection", features }),
  );
  return new Response(body, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
