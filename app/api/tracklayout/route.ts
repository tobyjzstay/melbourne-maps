import { TRACKLAYOUT_PATH } from "@/app/api/gtfs-data";
import cache from "memory-cache";
import { readFile } from "node:fs/promises";
import { promisify } from "util";
import zlib from "zlib";
import { buildTrackLayout, getTramTracks } from "../osmtracks";

const gzip = promisify(zlib.gzip);
const CACHE_KEY = "tracklayout";
const CACHE_MS = 7 * 86400000; // the tram track network barely changes

// The complete physical tram network as drawable geometry. Served from the
// pre-built gzipped blob (offline `pnpm run generate:tracks`) so the first request
// is instant — no runtime Overpass call. If the blob hasn't been generated yet it
// falls back to a live Overpass fetch (slow, but keeps the endpoint working).
export async function GET() {
  let body = cache.get(CACHE_KEY) as Buffer | null;
  if (!body) {
    try {
      body = await readFile(TRACKLAYOUT_PATH);
    } catch {
      // Not pre-built — fetch live and build the same payload.
      const layout = buildTrackLayout(await getTramTracks());
      body = await gzip(JSON.stringify(layout));
    }
    cache.put(CACHE_KEY, body, CACHE_MS);
  }

  return new Response(body as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}
