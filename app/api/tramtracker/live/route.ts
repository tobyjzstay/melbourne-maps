export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { refreshTramPositions, sweepLiveTrams } from "@/app/api/tram-sweep";

// Every running tram, built by sweeping stop departure boards, so it works when the GTFS-R tram feed is
// down. Lower-case path so it can't collide with a PascalCase TramTracker method in the [...method]
// proxy.
//
// The stop set is the hand-maintained list in app/lib/tram-stops.ts: 381 of the network's 1658 boards,
// which saw every running tram on four of five full-network scans. Re-check with `pnpm
// compare:tram-stops` after editing it.
export async function GET(request: Request) {
  const sweep = await sweepLiveTrams();
  // The sweep is cached for 30s (~330 upstream calls); advancing the estimates costs none, so positions
  // are exact at request time rather than up to a sweep old.
  refreshTramPositions();
  // `estimates` and `upcoming` go only to the tram named by `?detail=<fleetNumber>`. estimates are the
  // biggest thing in the payload (7.8 KB gz of 27.6 KB) and only a selected tram's stop timeline renders
  // them; `upcoming` feeds the panel's laterRuns guard (the tram-170 stale-trip case, see
  // onThisTramsRun), which stripping it fleet-wide silently disabled. Shallow copies: the sweep is shared
  // live state.
  const detail = new URL(request.url).searchParams.get("detail");
  const trimmed = {
    ...sweep,
    trams: sweep.trams.map((tram) =>
      String(tram.vehicleNo) === detail
        ? tram
        : { ...tram, estimates: [], upcoming: [] },
    ),
  };
  // Gzipped: polled, and 3.35 MB a time uncompressed.
  return gzipJson(trimmed);
}
