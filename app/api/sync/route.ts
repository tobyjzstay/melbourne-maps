export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import type { SyncResponse } from "@/types/sync";
import { shapeEvidenceFor, syncBatch } from "./sections";

// The metadata the app keeps current, in one request.
//
//   GET /api/sync                     → every section, whole
//   GET /api/sync?routes=3-109,3-110  → …plus those routes' per-shape evidence (see SyncShapes)
//
// Stateless: no cursor or conditional response, every request gets the complete answer (a few KB of
// route ids). One held batch answers every request inside its window (see syncBatch); its build time
// goes on the wire so a client can re-ask exactly when it expires.
export async function GET(request: Request) {
  const openRoutes = (new URL(request.url).searchParams.get("routes") ?? "")
    .split(",")
    .map((routeId) => routeId.trim())
    .filter(Boolean);

  const [{ sections, timestamp }, shapes] = await Promise.all([
    syncBatch(),
    openRoutes.length ? shapeEvidenceFor(openRoutes) : undefined,
  ]);

  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    openRoutes.length ? `(+shapes ${openRoutes.length})` : "",
  );
  return gzipJson({
    ...sections,
    ...(shapes ? { shapes } : {}),
    timestamp,
  } satisfies SyncResponse);
}
