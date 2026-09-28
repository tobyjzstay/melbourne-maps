/** Which REPLACE_SEGMENTS entries still match something in the CURRENT feed.
 *
 *  Reads the raw archive (data/source/gtfs.zip + future.zip), not gtfs.sqlite — the ingest has already
 *  applied the corrections there, so the matched runs are gone by definition. Applies the fixes to each
 *  shape exactly as correctShapes does (same order, same 2 m tolerance) and counts the hits. */
import { SOURCE_ZIP, FUTURE_ZIP } from "@/app/api/gtfs-data";
import { Filename, parseRows } from "@/app/api/parser";
import { haversine, type Point } from "@/app/lib/geo";
import { REPLACE_SEGMENTS } from "@/app/lib/shape-fixes";
import type { Shape } from "@/types/gtfs";
import JSZip from "jszip";
import StreamZip from "node-stream-zip";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const SEG_MATCH_M = 2;

// Rough 100 m cell, as one number: a Set of strings over ~10M points is the whole runtime otherwise.
const cellKey = (lat: number, lon: number) =>
  Math.round(lat * 1000) * 1_000_000 + Math.round(lon * 1000);

// Which fixes could possibly start in each cell — the fix's first point, spread over its 3x3
// neighbourhood so a point on a cell boundary still finds it.
const cellToFix = new Map<number, number[]>();
REPLACE_SEGMENTS.forEach((fix, index) => {
  const first = fix.match[0];
  if (!first) return;
  for (let dLat = -1; dLat <= 1; dLat++)
    for (let dLon = -1; dLon <= 1; dLon++) {
      const key =
        cellKey(first.latitude, first.longitude) + dLat * 1_000_000 + dLon;
      const list = cellToFix.get(key);
      if (list) list.push(index);
      else cellToFix.set(key, [index]);
    }
});

const hits = new Array(REPLACE_SEGMENTS.length).fill(0) as number[];
const hitShapes = REPLACE_SEGMENTS.map(() => new Set<string>());

const FULL = process.argv.includes("--full");

// Nearest approach of any shape point to each fix's first point, so a fix that never applies can say how
// far off it is: metres out, or nowhere near the feed at all.
const nearest = REPLACE_SEGMENTS.map(() => Infinity);

function applyFixes(points: Point[], shapeId: string) {
  const candidates = new Set<number>();
  for (const point of points) {
    const list = cellToFix.get(cellKey(point.latitude, point.longitude));
    if (list)
      for (const index of list) {
        candidates.add(index);
        nearest[index] = Math.min(
          nearest[index],
          haversine(point, REPLACE_SEGMENTS[index].match[0]),
        );
      }
  }
  // --full drops the prefilter: every fix is tried on every shape, in file order, exactly as the ingest
  // does it. Slower, and the answer to "could an EARLIER fix's replacement be what a later one matches?"
  if (FULL)
    for (let index = 0; index < REPLACE_SEGMENTS.length; index++)
      candidates.add(index);
  if (candidates.size === 0) return;
  let out = points;
  for (const index of [...candidates].sort((a, b) => a - b)) {
    const { match, replacement } = REPLACE_SEGMENTS[index];
    if (match.length < 1) continue;
    // Cheap degree box before the trig: 2 m is 1.8e-5° of latitude and 2.3e-5° of longitude here, so a
    // 3e-5 box can only ever be generous. Without it --full spends its whole runtime in haversine.
    const same = (a: Point, b: Point) =>
      Math.abs(a.latitude - b.latitude) <= 3e-5 &&
      Math.abs(a.longitude - b.longitude) <= 3e-5 &&
      haversine(a, b) <= SEG_MATCH_M;
    const next: Point[] = [];
    let i = 0;
    while (i < out.length) {
      if (
        i + match.length <= out.length &&
        match.every((sp, k) => same(out[i + k], sp))
      ) {
        next.push(...replacement);
        i += match.length;
        hits[index]++;
        hitShapes[index].add(shapeId);
      } else {
        next.push(out[i++]);
      }
    }
    out = next;
  }
}

async function scan(archivePath: string) {
  const outer = new StreamZip.async({ file: archivePath });
  const folders = Object.keys(await outer.entries())
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((folder): folder is string => !!folder)
    .sort((a, b) => Number(a) - Number(b));
  let shapes = 0;
  for (const folder of folders) {
    const zip = await new JSZip().loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const file = zip.file("shapes.txt");
    if (!file) continue;
    const lines = createInterface({
      input: file.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let currentId: string | null = null;
    let points: Array<[number, number, number]> = [];
    const flush = () => {
      if (currentId === null || points.length === 0) return;
      points.sort((a, b) => a[0] - b[0]);
      applyFixes(
        points.map(([, latitude, longitude]) => ({ latitude, longitude })),
        `${folder}/${currentId}`,
      );
      shapes++;
      points = [];
    };
    for await (const row of parseRows(Filename.Shapes, lines)) {
      const shape = row as Shape;
      if (!shape.shape_id) continue;
      if (shape.shape_id !== currentId) {
        flush();
        currentId = shape.shape_id;
      }
      points.push([
        shape.shape_pt_sequence ?? 0,
        shape.shape_pt_lat,
        shape.shape_pt_lon,
      ]);
    }
    flush();
    console.log(`  ${archivePath.split("/").pop()} folder ${folder}: ${shapes} shapes so far`); // prettier-ignore
  }
  await outer.close();
  return shapes;
}

// The human name of each entry lives in the comment above it, not in the data.
function labels(): string[] {
  const source = readFileSync("app/lib/shape-fixes.ts", "utf8").split("\n");
  const out: string[] = [];
  // The FIRST line of the comment block above the entry: where a block runs to several lines the rest of
  // it explains the fix, and the name is the opener. A blank line ends a block.
  let block: string[] = [];
  for (const line of source) {
    const isComment = /^\s*\/\/ (.+)/.exec(line);
    if (isComment) block.push(isComment[1].trim());
    else if (/^\s{4}match:\s*\[/.test(line)) out.push(block[0] ?? "");
    else if (!line.trim()) block = [];
  }
  return out;
}

async function main() {
  const names = labels();
  let total = await scan(SOURCE_ZIP);
  if (existsSync(FUTURE_ZIP)) total += await scan(FUTURE_ZIP);

  console.log(`\n${total} shapes scanned, ${REPLACE_SEGMENTS.length} fixes, ${names.length} labels parsed\n`); // prettier-ignore
  const dead = REPLACE_SEGMENTS.map((fix, index) => ({ fix, index })).filter(
    ({ index }) => hits[index] === 0,
  );
  console.log(`DEAD (never applied): ${dead.length}`);
  for (const { fix, index } of dead)
    console.log(
      `  #${index}  ${names[index] ?? "?"}  (match ${fix.match.length} pts, replacement ${fix.replacement.length} pts, nearest feed point to match[0]: ${nearest[index] === Infinity ? ">100 m" : `${nearest[index].toFixed(1)} m`})`,
    );
  console.log(`\nAPPLIED: ${REPLACE_SEGMENTS.length - dead.length}`);
  for (let index = 0; index < REPLACE_SEGMENTS.length; index++)
    if (hits[index] > 0)
      console.log(
        `  #${index}  ${hits[index]} runs in ${hitShapes[index].size} shapes  ${names[index] ?? "?"}`,
      );
}

void main();
