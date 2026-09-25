// Every zip in data/source: its real calendar coverage, feed_info, and whether it is already ingested.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import JSZip from "jszip";
import StreamZip from "node-stream-zip";

const DIR = "data/source";

async function sha(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}

async function inspect(zipPath: string) {
  const outer = new StreamZip.async({ file: zipPath });
  const entries = await outer.entries();
  const folders = Object.keys(entries)
    .map((name) => /^([^/]+)\/google_transit\.zip$/.exec(name)?.[1])
    .filter((f): f is string => !!f);
  let from: string | null = null,
    to: string | null = null;
  const feedInfo = new Set<string>();
  const stamps = new Set<string>();
  for (const name of Object.keys(entries)) {
    const t = (entries[name] as { time?: number }).time;
    if (t) stamps.add(new Date(t).toISOString().slice(0, 10));
  }
  for (const folder of folders) {
    const zip = await JSZip.loadAsync(
      await outer.entryData(`${folder}/google_transit.zip`),
    );
    const info = zip.file("feed_info.txt");
    if (info) {
      const text = await info.async("string");
      const [head, ...rest] = text.trim().split(/\r?\n/);
      const cols = head.split(",").map((c) => c.replace(/^﻿?"|"$/g, "").trim());
      for (const line of rest.slice(0, 1)) {
        const f = line.split(",").map((c) => c.replace(/^"|"$/g, "").trim());
        const pick = (k: string) =>
          cols.indexOf(k) >= 0 ? f[cols.indexOf(k)] : "";
        feedInfo.add(
          [pick("feed_version"), pick("feed_start_date"), pick("feed_end_date")]
            .filter(Boolean)
            .join(" "),
        );
      }
    }
    const cal = zip.file("calendar.txt");
    if (!cal) continue;
    const lines = createInterface({
      input: cal.nodeStream("nodebuffer"),
      crlfDelay: Infinity,
    });
    let cols: string[] | null = null;
    for await (const line of lines) {
      if (!line) continue;
      const fields = line
        .split(",")
        .map((f) => f.replace(/^﻿?"|"$/g, "").trim());
      if (!cols) {
        cols = fields;
        continue;
      }
      const start = fields[cols.indexOf("start_date")];
      const end = fields[cols.indexOf("end_date")];
      if (start && (from === null || start < from)) from = start;
      if (end && (to === null || end > to)) to = end;
    }
  }
  await outer.close();
  return {
    from,
    to,
    folders: folders.length,
    stamps: [...stamps].sort(),
    feedInfo: [...feedInfo].slice(0, 2),
  };
}

async function main() {
  const db = new DatabaseSync("data/gtfs-layers.sqlite", { readOnly: true });
  const ingested = new Map<string, string>(
    (
      db.prepare("SELECT label, source_sha FROM layers").all() as Array<{
        label: string;
        source_sha: string;
      }>
    ).map((r) => [r.source_sha, r.label]),
  );

  const files = (await readdir(DIR))
    .filter((f) => f.endsWith(".zip") && f !== "future.zip")
    .sort();
  const seen = new Map<string, string>();
  for (const file of files) {
    const path = `${DIR}/${file}`;
    const digest = await sha(path);
    const dup = seen.get(digest);
    seen.set(digest, dup ?? file);
    const info = await inspect(path);
    console.log(
      file.padEnd(30) +
        " sha " +
        digest +
        "  cal " +
        (info.from ?? "?") +
        "-" +
        (info.to ?? "?") +
        "  folders " +
        String(info.folders).padStart(2) +
        "  stamps " +
        info.stamps.join("/") +
        (ingested.has(digest)
          ? "  INGESTED as " + ingested.get(digest)
          : "  not ingested") +
        (dup ? "  DUPLICATE of " + dup : ""),
    );
    if (info.feedInfo.length)
      console.log("".padEnd(30) + " feed_info: " + info.feedInfo.join(" | "));
  }
  process.exit(0);
}
void main();
