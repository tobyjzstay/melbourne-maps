import { getTramTrackBlob } from "../osmtracks";

// The physical tram network as GeoJSON, from the pre-built gzipped blob (`pnpm run generate:tracks`),
// warmed on server start in instrumentation.ts.
export async function GET() {
  return new Response((await getTramTrackBlob()) as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
