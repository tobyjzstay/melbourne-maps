// Read back what archive-trams.ts stored.
//
//   pnpm replay:trams                       the newest block
//   pnpm replay:trams <file.zst>            a specific block
//   pnpm replay:trams 2026-09-04            every block of a day, summarised
//
// The archive's job is to still answer questions later, so this decodes each frame with the same code the
// app uses rather than trusting the header: a GTFS-R frame back through the protobuf bindings, a
// TramTracker frame back through JSON. If that works, the block is replayable; if it doesn't, the block is
// silence that looks like data.
import { unpackBlock, type ArchiveFrame } from "@/app/lib/archive";
import { getTimestamp } from "@/app/lib/timestamp";
import type { StopScan } from "./scan-tram-stops";
import type { FleetScan } from "./scan-tram-fleet";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import fs from "node:fs";
import path from "node:path";

const ARCHIVE_DIR = process.env.ARCHIVE_DIR ?? "data/tram-archive";

/** Every stored block, oldest first. */
export function listBlocks(day?: string): string[] {
  if (!fs.existsSync(ARCHIVE_DIR)) return [];
  const days = day
    ? [day]
    : fs
        .readdirSync(ARCHIVE_DIR)
        .filter((name) => /^\d{4}-\d{2}-\d{2}$/.test(name))
        .sort();
  return days.flatMap((name) => {
    const dir = path.join(ARCHIVE_DIR, name);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".zst"))
      .sort()
      .map((file) => path.join(dir, file));
  });
}

/** What one frame turns back into — the counts worth asserting a replay by. */
function describe(frame: ArchiveFrame): string {
  if (frame.source === "tram-vp" || frame.source === "tram-tu") {
    const feed = transit_realtime.FeedMessage.decode(frame.body);
    const entities = feed.entity ?? [];
    const positions = entities.filter((entity) => entity.vehicle?.position);
    const updates = entities.filter((entity) => entity.tripUpdate);
    return frame.source === "tram-vp"
      ? `${entities.length} entities, ${positions.length} with a position`
      : `${entities.length} entities, ${updates.length} trip updates`;
  }
  const text = Buffer.from(frame.body).toString("utf8");
  if (frame.source === "tt-boards") {
    const scan = JSON.parse(text) as StopScan;
    const rows = Object.values(scan.boards).reduce(
      (total, board) => total + board.length,
      0,
    );
    const trams = new Set(
      Object.values(scan.boards).flatMap((board) =>
        board.map((row) => row.vehicleNo).filter(Boolean),
      ),
    );
    return `${scan.stopsPolled} stops (${scan.stopsFailed} failed), ${rows} rows, ${trams.size} trams`;
  }
  if (frame.source === "tt-fleet") {
    const scan = JSON.parse(text) as FleetScan;
    const runs = Object.values(scan.runs);
    return `${scan.fleetPolled} numbers, ${runs.length} answered, ${
      runs.filter((run) => run.stops.length > 0).length
    } with a run`;
  }
  return `${frame.body.byteLength} bytes`;
}

function main() {
  const target = process.argv[2];
  const blocks = /^\d{4}-\d{2}-\d{2}$/.test(target ?? "")
    ? listBlocks(target)
    : target
      ? [target]
      : listBlocks().slice(-1);
  if (blocks.length === 0) {
    console.error(`${getTimestamp()} no blocks under ${ARCHIVE_DIR}`);
    process.exit(1);
  }

  let frames = 0;
  let raw = 0;
  let stored = 0;
  const bySource = new Map<string, number>();
  const detail = blocks.length === 1;
  for (const file of blocks) {
    const compressed = fs.readFileSync(file);
    const unpacked = unpackBlock(compressed);
    stored += compressed.length;
    if (detail) console.log(`${file}: ${unpacked.length} frames`);
    for (const frame of unpacked) {
      frames++;
      raw += frame.body.byteLength;
      bySource.set(frame.source, (bySource.get(frame.source) ?? 0) + 1);
      if (detail)
        console.log(
          `  ${new Date(frame.at).toISOString().slice(11, 19)} ${frame.source.padEnd(9)} ${String(
            frame.body.byteLength,
          ).padStart(8)} B → ${describe(frame)}`,
        );
    }
  }
  const span =
    blocks.length > 1
      ? (() => {
          const first = unpackBlock(fs.readFileSync(blocks[0]))[0]?.at;
          const last = unpackBlock(fs.readFileSync(blocks[blocks.length - 1]));
          const end = last[last.length - 1]?.at;
          return first && end ? (end - first) / 3_600_000 : 0;
        })()
      : 0;
  console.log(
    `\n${blocks.length} block(s), ${frames} frames (${[...bySource]
      .map(([source, n]) => `${source} ${n}`)
      .join(", ")}), ${(raw / 1024 / 1024).toFixed(1)} MB raw → ${(
      stored /
      1024 /
      1024
    ).toFixed(2)} MB stored (${((1 - stored / raw) * 100).toFixed(1)}% saved)` +
      (span > 0.05
        ? `; ${span.toFixed(2)}h archived, ${((stored / 1024 / 1024 / span) * 20).toFixed(0)} MB per 20-hour service day`
        : ""),
  );
}

if (process.argv[1]?.includes("replay-trams")) main();
