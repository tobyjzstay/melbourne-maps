import cache from "memory-cache";
import { readFile, stat } from "node:fs/promises";

const TTL_MS = 7 * 86_400_000;

// The key each blob is currently held under, so a rebuilt file drops the superseded buffer (~200 KB)
// instead of leaving it resident until its TTL.
const heldKeyByName = new Map<string, string>();

/**
 * A pre-built track blob, served from memory but re-read when the file changes: its size and mtime are
 * in the cache key, so `pnpm run generate:tracks` is picked up by the next request without a restart.
 * `build` is the live Overpass fallback when there is no pre-built file.
 */
export async function getTrackBlob(
  name: string,
  path: string,
  build: () => Promise<Buffer>,
): Promise<Buffer> {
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
  let body: Buffer;
  try {
    body = await readFile(path);
  } catch {
    body = await build();
  }
  const previous = heldKeyByName.get(name);
  if (previous && previous !== key) cache.del(previous);
  heldKeyByName.set(name, key);
  cache.put(key, body, TTL_MS);
  return body;
}
