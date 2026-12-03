import { registerMap } from "@/app/api/memory-report";
import { unpackBlock, type ArchiveFrame } from "@/app/lib/archive";
import fs from "node:fs";
import path from "node:path";

// Random access into what archive-trams.ts stored: "what did we have at 14:32 last Tuesday?", asked by
// the time-travel picker on every change.
//
// No index needed: a block's filename is the receipt time of its first frame, so the block covering an
// instant is the last one named at or before it (binary search over the sorted listing). Decompressing a
// block costs ~60 ms for ~4.5 MB of frames, hence the cache.

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";
// The client asks for positions and the sweep at the same instant, and dragging the picker walks one
// block at a time; four covers that plus a step backwards.
const CACHE_BLOCKS = 4;
// For a source the chosen block lacks. `tt-boards` lands every ~2 minutes and blocks are ~5, so one back
// is nearly always enough; three covers a sweep outage.
const LOOKBACK_BLOCKS = 3;
// The archiver adds a block every ~5 minutes; a live-tailing picker should see it.
const LISTING_TTL_MS = 30_000;

/** `2026-09-11T13-06-43-549Z.zst` → epoch ms, or null if the name isn't one of ours. */
export function blockStartAt(file: string): number | null {
  const name = path.basename(file, ".zst");
  // The archiver swaps `:` and `.` in the ISO string for `-`. Matched rather than replaced-through: names
  // that aren't ours (a bare `2026-09-11`, a second-resolution stamp) would parse to the wrong instant.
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

function framesOf(file: string): ArchiveFrame[] {
  const hit = unpacked.get(file);
  if (hit) {
    // Re-insert so iteration order is least-recently-used first.
    unpacked.delete(file);
    unpacked.set(file, hit);
    return hit;
  }
  let frames: ArchiveFrame[];
  try {
    frames = unpackBlock(fs.readFileSync(file));
  } catch {
    // A truncated block (archiver killed mid-write) is silence; the lookback moves to the previous one.
    frames = [];
  }
  unpacked.set(file, frames);
  if (unpacked.size > CACHE_BLOCKS)
    unpacked.delete(unpacked.keys().next().value!);
  return frames;
}

/** -1 when `at` predates the archive. */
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

/** The first and last frame the archive holds, or null when it holds none. */
export function archiveCoverage(): { from: number; to: number } | null {
  const all = blocks();
  if (all.length === 0) return null;
  const last = framesOf(all[all.length - 1].path);
  // Frames are in receipt order. An unreadable final block falls back to when it opened.
  const to = last.length ? last[last.length - 1].at : all[all.length - 1].at;
  return { from: all[0].at, to };
}

/**
 * The newest frame of `source` received at or before `at`. Not "nearest": that can be from after the
 * instant, letting the snapshot know things the moment didn't.
 *
 * Null when nothing of that source arrived in the LOOKBACK_BLOCKS before `at` (before the archive starts,
 * an archiver outage, or the source failing upstream).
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

// Sizes for /api/debug/memory.
registerMap("archive-store.unpacked", unpacked);
