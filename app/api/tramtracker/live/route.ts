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
export async function GET() {
  const sweep = await sweepLiveTrams();
  // Advance the estimates to NOW before serving. The sweep itself is cached for 30s because it costs ~330
  // upstream calls; motion costs none, so it runs on every request and the positions are exact at the
  // moment they're asked for rather than up to a sweep old.
  refreshTramPositions();
  // Gzipped: this is polled, and uncompressed it was 3.35 MB a time — see gzipJson.
  return gzipJson(sweep);
}
