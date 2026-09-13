import { unpackBlock, type ArchiveFrame } from "@/app/lib/archive";
import fs from "node:fs";
import path from "node:path";

// Random access into what archive-trams.ts stored.
//
// The archive is written for completeness, not for lookup: blocks of ~5 minutes of frames, compressed
// together (see app/lib/archive.ts), one directory per UTC day. Replaying it start to finish is what
// scripts/replay-trams.ts does. This is the other question — "what did we have at 14:32 last Tuesday?" —
// which the time-travel picker asks on every change.
//
// Answering it needs no index. A block's FILENAME is the receipt time of its first frame, so the block
// covering an instant is the last one named at or before it, found by binary search over a sorted
// directory listing. The only cost is decompressing that block (~60 ms for ~4.5 MB of frames), which is
// why the last few stay in memory.

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";
// Two consecutive picks of the same block are the common case — the client asks for positions and the
// sweep at the same instant, and dragging the picker walks one block at a time. Four covers that plus a
// step backwards without re-reading.
const CACHE_BLOCKS = 4;
// How far back to look for a frame of a source that the chosen block doesn't contain. `tt-boards` lands
// every ~2 minutes and blocks are ~5, so one block back is nearly always enough; three covers a gap
// where the sweep failed for a while without walking the whole archive.
const LOOKBACK_BLOCKS = 3;
// How stale the directory listing may be. The archiver adds a block every ~5 minutes; re-reading two
// small directories that often is nothing, and it means a live-tailing picker sees new blocks.
const LISTING_TTL_MS = 30_000;

/** `2026-09-11T13-06-43-549Z.zst` → epoch ms, or null if the name isn't one of ours. */
export function blockStartAt(file: string): number | null {
  const name = path.basename(file, ".zst");
  // The archiver writes an ISO string with `:` and `.` swapped for `-`, since `:` is not a filename.
  // Matched rather than replaced-through: a name that isn't ours must come back null, and several that
  // aren't (a bare `2026-09-11`, a second-resolution stamp) are things Date.parse would happily accept
  // and place on the wrong instant.
  const parts = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/.exec(
    name,
  );
  if (!parts) return null;
  const at = Date.parse(
    `${parts[1]}T${parts[2]}:${parts[3]}:${parts[4]}.${parts[5]}Z`,
  );
  return Number.isNaN(at) ? null : at;
}

type Listing = { blocks: { at: number; path: string }[]; readAt: number };
let listing: Listing | null = null;

/** Every stored block, oldest first, with the instant each one opened at. */
function blocks(): { at: number; path: string }[] {
  if (listing && Date.now() - listing.readAt < LISTING_TTL_MS)
    return listing.blocks;
  const found: { at: number; path: string }[] = [];
  if (fs.existsSync(ARCHIVE_DIR))
    for (const day of fs.readdirSync(ARCHIVE_DIR).sort()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      const dir = path.join(ARCHIVE_DIR, day);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const file of fs.readdirSync(dir).sort()) {
        if (!file.endsWith(".zst")) continue;
        const full = path.join(dir, file);
        const at = blockStartAt(full);
        if (at != null) found.push({ path: full, at });
      }
    }
  found.sort((a, b) => a.at - b.at);
  listing = { blocks: found, readAt: Date.now() };
  return found;
}

const unpacked = new Map<string, ArchiveFrame[]>();

/** One block's frames, decompressed at most once per CACHE_BLOCKS-deep rotation. */
function framesOf(file: string): ArchiveFrame[] {
  const hit = unpacked.get(file);
  if (hit) {
    // Re-insert so the map's iteration order is least-recently-used first.
    unpacked.delete(file);
    unpacked.set(file, hit);
    return hit;
  }
  let frames: ArchiveFrame[];
  try {
    frames = unpackBlock(fs.readFileSync(file));
  } catch {
    // A truncated block (the archiver was killed mid-write) is silence, not an error worth failing the
    // request over — the lookback below moves on to the previous one.
    frames = [];
  }
  unpacked.set(file, frames);
  if (unpacked.size > CACHE_BLOCKS)
    unpacked.delete(unpacked.keys().next().value!);
  return frames;
}

/** Index of the last block opened at or before `at`, or -1 when `at` predates the archive. */
function blockIndexAt(at: number): number {
  const all = blocks();
  let low = 0;
  let high = all.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (all[mid].at <= at) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** What the archive can answer for: the first frame it holds and the last, or null when it holds none. */
export function archiveCoverage(): { from: number; to: number } | null {
  const all = blocks();
  if (all.length === 0) return null;
  const last = framesOf(all[all.length - 1].path);
  // A block's frames are in receipt order, so the last one is the newest instant we hold. An unreadable
  // final block falls back to when it opened.
  const to = last.length ? last[last.length - 1].at : all[all.length - 1].at;
  return { from: all[0].at, to };
}

/**
 * The newest frame of `source` received at or before `at`.
 *
 * "At or before" rather than "nearest" deliberately: the picker is showing the state of the world as it
 * was at that instant, and the nearest frame can be one from AFTER it — a board naming a tram that had
 * not yet been seen. Reaching forward would let the snapshot know things the moment didn't.
 *
 * Null when nothing of that source was received in the LOOKBACK_BLOCKS before `at` — an instant before
 * the archive starts, inside a gap where the archiver was down, or a source that was failing upstream.
 */
export function frameAt(source: string, at: number): ArchiveFrame | null {
  const all = blocks();
  const start = blockIndexAt(at);
  if (start < 0) return null;
  for (
    let index = start;
    index >= 0 && index > start - LOOKBACK_BLOCKS;
    index--
  ) {
    const frames = framesOf(all[index].path);
    for (let i = frames.length - 1; i >= 0; i--)
      if (frames[i].source === source && frames[i].at <= at) return frames[i];
  }
  return null;
}
