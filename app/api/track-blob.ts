import { registerCache } from "@/app/api/memory-report";
import { cache } from "@/app/api/shared-cache";
import { readFile, stat } from "node:fs/promises";
import { getTimestamp } from "@/app/lib/timestamp";

const TTL_MS = 7 * 86_400_000;

// The key each blob is currently held under, so a rebuilt file drops the superseded buffer (~200 KB)
// instead of leaving it resident until its TTL.
const heldKeyByName = new Map<string, string>();

/** After a failed live build, how long before another is tried. */
const RETRY_AFTER_FAILURE_MS = 10 * 60_000;
const building = new Map<string, Promise<void>>();
const failedAt = new Map<string, number>();

/**
 * A pre-built track blob, served from memory but re-read when the file changes: its size and mtime are
 * in the cache key, so `pnpm run generate:tracks` is picked up by the next request without a restart.
 *
 * `build` is the live Overpass fallback when there is no pre-built file. It runs in the background and this
 * answers null meanwhile: the queries take minutes and can fail, and no request should wait on them.
 */
export async function getTrackBlob(
  name: string,
  path: string,
  build: () => Promise<Buffer>,
): Promise<Buffer | null> {
  let stamp = "none"; // no file on disk: the live build is cached under its own key
  try {
    const info = await stat(path);
    stamp = `${info.size}:${info.mtimeMs}`;
  } catch {
    /* fall through to the live build */
  }
  const key = `track-blob:${name}:${stamp}`;
  const cached = cache.get(key) as Buffer | null;
  if (cached) return cached;
  try {
    return hold(name, key, await readFile(path));
  } catch {
    startBuild(name, key, build);
    return null;
  }
}

function hold(name: string, key: string, body: Buffer): Buffer {
  const previous = heldKeyByName.get(name);
  if (previous && previous !== key) cache.del(previous);
  heldKeyByName.set(name, key);
  cache.put(key, body, TTL_MS);
  return body;
}

function startBuild(name: string, key: string, build: () => Promise<Buffer>) {
  if (building.has(name)) return;
  if (Date.now() - (failedAt.get(name) ?? 0) < RETRY_AFTER_FAILURE_MS) return;
  building.set(
    name,
    build()
      .then((body) => {
        hold(name, key, body);
      })
      .catch((error) => {
        failedAt.set(name, Date.now());
        console.error(
          getTimestamp(),
          `${name}: live build failed; next try in ${RETRY_AFTER_FAILURE_MS / 60_000} min —`,
          (error as Error)?.message ?? error,
        );
      })
      .finally(() => building.delete(name)),
  );
}

/** A track blob's response, or 503 while it is still being built. */
export function trackBlobResponse(body: Buffer | null): Response {
  if (!body)
    return new Response("Track layer not built yet", {
      status: 503,
      headers: { "Retry-After": "60" },
    });
  return new Response(body as BodyInit, {
    headers: {
      "Content-Type": "application/json",
      "Content-Encoding": "gzip",
    },
  });
}

// Sizes for /api/debug/memory.
registerCache("track-blob", cache);
