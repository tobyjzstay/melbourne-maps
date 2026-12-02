export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { emptySweep, sweepFromArchive } from "@/app/api/history-sweep";

// The tram sweep at `?at=<epoch ms>`, rebuilt from archived TramTracker scans. Same payload as
// /api/tramtracker/live, deliberately not the same code path: see app/api/history-sweep.ts.
export async function GET(request: Request) {
  const at = Number(new URL(request.url).searchParams.get("at"));
  if (!Number.isFinite(at))
    return Response.json({ error: "at must be epoch ms" }, { status: 400 });
  const sweep = (await sweepFromArchive(at)) ?? emptySweep(at);
  return gzipJson(sweep);
}
