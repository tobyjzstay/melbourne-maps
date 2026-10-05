import cache from "memory-cache";
import { readFile, stat } from "node:fs/promises";

// The track networks barely change, so a blob that is still the same file is worth holding onto.
const TTL_MS = 7 * 86_400_000;

// The cache key each blob is currently held under, so a rebuilt file can drop the superseded buffer
// instead of leaving ~200 KB of dead geometry resident until its TTL runs out.
const held = new Map<string, string>();

/**
 * A pre-built track blob, read once and then served from memory — but re-read when the FILE changes.
 *
 * The file's size and mtime are part of the cache key, so `pnpm run generate:tracks` is picked up by
 * the next request instead of on the next restart. That mattered: the key used to be the bare name
 * with a seven-day TTL, so a regenerated blob was invisible to a running server, and no amount of
 * reloading (or disabling the browser cache) could show it — the staleness was upstream of the
 * browser entirely.
 *
 * `build` is the live Overpass fallback for when there is no pre-built file at all.
 */
export async function getTrackBlob(
  name: string,
  path: string,
  build: () => Promise<Buffer>,
): Promise<Buffer> {
  let stamp = "none"; // no file on disk — the live build below is the answer, cached under its own key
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
  const previous = held.get(name);
  if (previous && previous !== key) cache.del(previous);
  held.set(name, key);
  cache.put(key, body, TTL_MS);
  return body;
}
