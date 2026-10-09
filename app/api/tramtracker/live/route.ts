export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { refreshTramPositions, sweepLiveTrams } from "@/app/api/tram-sweep";

// Every tram currently running, with its route, destination, accessibility and next predicted stop —
// built by sweeping stop departure boards, so it works when the GTFS-R tram feed is down (which, at the
// time of writing, it routinely is). See app/api/tram-sweep.ts for why the stop set is what it is.
//
// Lower-case path so it can't collide with a TramTracker web method, which the sibling
// [...method] proxy dispatches by exact PascalCase name.
//
// The stop set is the hand-maintained list in app/lib/tram-stops.ts, not a rule. Measured against
// five full-network scans it sees every running tram on four of them and all but one on the fifth, from
// 381 boards of the network's 1658; `pnpm compare:tram-stops` re-checks that against any stored scan
// after the list is edited.
export async function GET(request: Request) {
  const sweep = await sweepLiveTrams();
  // Advance the estimates to NOW before serving. The sweep itself is cached for 30s because it costs ~330
  // upstream calls; motion costs none, so it runs on every request and the positions are exact at the
  // moment they're asked for rather than up to a sweep old.
  refreshTramPositions();
  // PER-STOP PREDICTIONS ARE SENT FOR ONE TRAM, NOT THE FLEET.
  //
  // `estimates` is ~9 upcoming stops per tram and the single biggest thing in this payload (7.8 KB gz
  // of 27.6 KB). Exactly one surface renders them — the stop timeline of a SELECTED tram — so every
  // other client was downloading 150 trams' worth to draw none. `?detail=<fleetNumber>` is that
  // surface asking for the one it has open.
  //
  // `upcoming` is scoped the same way, and for the same reason: the one reader is the information
  // panel's `laterRuns`, which asks whether the trip a SELECTED tram's feed entry names is a run it has
  // not started yet (see onThisTramsRun). Stripping it fleet-wide silently disabled that guard — the
  // check it protects is the tram-170 case, a stale feed entry carrying a trip the sweep has moved on
  // from — so it travels with `estimates`, for the detailed tram only.
  //
  // A shallow copy per tram — the sweep behind this is the server's live in-memory state, shared with
  // the merge and the status dots, and must not be edited to shape one response.
  const detail = new URL(request.url).searchParams.get("detail");
  const trimmed = {
    ...sweep,
    trams: sweep.trams.map((tram) =>
      String(tram.vehicleNo) === detail
        ? tram
        : { ...tram, estimates: [], upcoming: [] },
    ),
  };
  // Gzipped: this is polled, and uncompressed it was 3.35 MB a time — see gzipJson.
  return gzipJson(trimmed);
}
