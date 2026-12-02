import { getRailTrackBlob } from "../osmrail";
import { trackBlobResponse } from "../track-blob";

// Served from a pre-built gzipped blob (`pnpm run generate:rail-tracks`), warmed on server start
// (instrumentation.ts); without one, a live Overpass build runs in the background and this answers 503.
export async function GET() {
  return trackBlobResponse(await getRailTrackBlob());
}
