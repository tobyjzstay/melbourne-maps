import { getTramTrackBlob } from "../osmtracks";
import { trackBlobResponse } from "../track-blob";

// The physical tram network as GeoJSON, from the pre-built gzipped blob (`pnpm run generate:tracks`),
// warmed on server start in instrumentation.ts; 503 while a missing blob is built live.
export async function GET() {
  return trackBlobResponse(await getTramTrackBlob());
}
