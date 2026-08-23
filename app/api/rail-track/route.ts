import { getRailTrackBlob } from "../osmrail";

// The Victorian heavy-rail network as drawable GeoJSON (per-way gauge/usage/service/status for the
// client's category filter). Served from a pre-built gzipped blob (offline `pnpm run generate:rail-tracks`),
// warmed on server start (instrumentation.ts) so the first request is instant — no runtime Overpass call.
// Falls back to a live Overpass build if the blob is missing. See getRailTrackBlob for the shared logic.
export async function GET() {
  return new Response((await getRailTrackBlob()) as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
