import { getTramTrackBlob } from "../osmtracks";

// The complete physical tram network as drawable GeoJSON. Served from a pre-built gzipped blob (offline
// `pnpm run generate:tracks`), warmed on server start (instrumentation.ts) so the first request is
// instant — no runtime Overpass call. Falls back to a live Overpass build if the blob is missing. See
// getTramTrackBlob for the cache/blob/fallback logic (shared with the warmer).
export async function GET() {
  return new Response((await getTramTrackBlob()) as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
