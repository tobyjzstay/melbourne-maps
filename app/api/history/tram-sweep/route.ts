export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { emptySweep, sweepFromArchive } from "@/app/api/history-sweep";

// The tram sweep as it stood at `?at=<epoch ms>`, rebuilt from archived TramTracker scans.
//
// Stands in for /api/tramtracker/live while the picker holds an instant. Same payload type, same
// gzipping — and deliberately NOT the same code path: see app/api/history-sweep.ts for why a replay
// cannot run through the live sweep's accumulated state.
export async function GET(request: Request) {
  const at = Number(new URL(request.url).searchParams.get("at"));
  if (!Number.isFinite(at))
    return Response.json({ error: "at must be epoch ms" }, { status: 400 });
  const sweep = (await sweepFromArchive(at)) ?? emptySweep(at);
  return gzipJson(sweep);
}
