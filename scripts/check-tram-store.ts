// Does the derived store still agree with the archive it was built from?
//
//   pnpm check:tram-store
//
// The store exists so a page doesn't have to open 300 compressed blocks, and the whole bargain depends on
// it saying the same thing. This reads one window both ways and compares call by call.
//
// A small tail of differences is expected and is the store being MORE right, not less: a call is refined
// while the tram approaches, so its predicted time moves. Reading blocks, the merge only sees the
// mentions inside the window it opened; the store has every block ever indexed, so its value is the final
// one — and a final value can land the far side of a window edge the partial one sat inside.
import { readTramHistoryFromBlocks } from "@/app/api/tram-history";
import { readTramHistory } from "@/app/api/tram-index";

function main() {
  const to = Date.parse("2026-09-06T04:32:00+10:00");
  const from = to - 6 * 3_600_000;
  const started = Date.now();
  const blocks = readTramHistoryFromBlocks(from, to);
  const blockMs = Date.now() - started;
  const then = Date.now();
  const store = readTramHistory(from, to);
  const storeMs = Date.now() - then;

  const key = (s: { at: number; routeNo: string; stopId: string }) =>
    `${s.routeNo}|${s.stopId}|${s.at}`;
  let same = 0,
    onlyBlocks = 0,
    onlyStore = 0,
    tramsDiff = 0;
  for (const [vehicleNo, tram] of blocks) {
    const other = store.get(vehicleNo);
    if (!other) {
      tramsDiff++;
      onlyBlocks += tram.stops.length;
      continue;
    }
    const mine = new Set(tram.stops.map(key));
    const theirs = new Set(other.stops.map(key));
    for (const k of mine)
      if (theirs.has(k)) same++;
      else onlyBlocks++;
    for (const k of theirs) if (!mine.has(k)) onlyStore++;
  }
  for (const [vehicleNo, tram] of store)
    if (!blocks.has(vehicleNo)) {
      tramsDiff++;
      onlyStore += tram.stops.length;
    }

  // Where do the differences sit? If they cluster at the window's start, they are calls the BLOCK reader
  // over-split: it only merges within the window it opened, while the store has every block ever indexed
  // and can join a call whose earlier mentions fall outside.
  const missing: number[] = [];
  for (const [vehicleNo, tram] of blocks) {
    const other = store.get(vehicleNo);
    if (!other) continue;
    const theirs = new Set(other.stops.map(key));
    for (const stop of tram.stops)
      if (!theirs.has(key(stop))) missing.push(stop.at);
  }
  missing.sort((a, b) => a - b);
  const intoWindow = (at: number) => ((at - from) / 60_000).toFixed(0);
  console.log(
    `  blocks-only calls sit ${
      missing.length
        ? `${intoWindow(missing[0])}–${intoWindow(missing[missing.length - 1])} min into a ${(
            (to - from) /
            60_000
          ).toFixed(
            0,
          )}-minute window; median ${intoWindow(missing[Math.floor(missing.length / 2)])}`
        : "nowhere"
    }`,
  );
  const firstHour = missing.filter((at) => at - from <= 3_600_000).length;
  console.log(
    `  ${firstHour} of ${missing.length} are in the window's first hour`,
  );

  const total = same + onlyBlocks + onlyStore;
  console.log(`window: 6h to the end of the 5 Sep service day`);
  console.log(
    `  blocks: ${blocks.size} trams, ${[...blocks.values()].reduce((n, t) => n + t.stops.length, 0)} calls in ${blockMs}ms`,
  );
  console.log(
    `  store : ${store.size} trams, ${[...store.values()].reduce((n, t) => n + t.stops.length, 0)} calls in ${storeMs}ms`,
  );
  console.log(
    `  identical calls ${same} (${((same / total) * 100).toFixed(2)}%), blocks-only ${onlyBlocks}, store-only ${onlyStore}, trams differing ${tramsDiff}`,
  );
  process.exit(0);
}
main();
