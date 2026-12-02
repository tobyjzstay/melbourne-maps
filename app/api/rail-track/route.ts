import { getRailTrackBlob } from "../osmrail";

// Served from a pre-built gzipped blob (`pnpm run generate:rail-tracks`), warmed on server start
// (instrumentation.ts); falls back to a live Overpass build if the blob is missing.
export async function GET() {
  return new Response((await getRailTrackBlob()) as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
