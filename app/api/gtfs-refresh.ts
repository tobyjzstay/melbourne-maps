import { spawn } from "node:child_process";
import { join } from "node:path";
import { checkForNewFeed } from "@/app/api/db";
import { getTimestamp } from "@/app/lib/timestamp";

/** Melbourne wall-clock time the daily refresh runs, "HH:MM": early, before the first services. */
const RUN_AT = process.env.GTFS_REFRESH_AT ?? "03:30";
const CHECK_EVERY_MS = 15 * 60_000;

const melbourneNow = () => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-AU", {
      timeZone: "Australia/Melbourne",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(new Date())
      .map((part) => [part.type, part.value]),
  );
  return {
    date: `${parts.year}${parts.month}${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
};

const state = globalThis as typeof globalThis & {
  __gtfsRefresh?: { lastRunDate: string | null; running: boolean };
};

/** Runs scripts/refresh-gtfs.ts once a day when GTFS_AUTO_REFRESH=1. A separate process: the build peaks
 *  around 2.7 GB, and the server only has to notice the new file (app/api/db.ts). Without the flag, run
 *  `pnpm refresh:gtfs` from cron or a systemd timer instead. */
export function startFeedRefresh(): void {
  if (process.env.GTFS_AUTO_REFRESH !== "1" || state.__gtfsRefresh) return;
  const refresh: { lastRunDate: string | null; running: boolean } = {
    lastRunDate: null,
    running: false,
  };
  state.__gtfsRefresh = refresh;
  console.info(
    getTimestamp(),
    `GTFS refresh: daily at ${RUN_AT} Melbourne time`,
  );
  const tick = () => {
    const now = melbourneNow();
    if (
      !refresh.running &&
      refresh.lastRunDate !== now.date &&
      now.time >= RUN_AT
    ) {
      refresh.lastRunDate = now.date;
      refresh.running = true;
      const child = spawn(
        join(process.cwd(), "node_modules", ".bin", "tsx"),
        ["--env-file-if-exists=.env.local", "scripts/refresh-gtfs.ts"],
        { stdio: "inherit" },
      );
      const done = (code: number | null) => {
        refresh.running = false;
        if (code !== 0)
          console.error(getTimestamp(), `GTFS refresh: exited with ${code}`);
        // Don't wait for the next periodic check to pick the new file up.
        checkForNewFeed();
      };
      child.once("exit", done);
      child.once("error", (error) => {
        console.error(getTimestamp(), "GTFS refresh: could not start", error);
        done(null);
      });
    }
    setTimeout(tick, CHECK_EVERY_MS).unref?.();
  };
  tick();
}
