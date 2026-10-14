export const dynamic = "force-dynamic";

import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import type { SyncResponse } from "@/types/sync";
import { shapeEvidenceFor, syncBatch } from "./sections";

// The metadata the app keeps current, in one request.
//
//   GET /api/sync                     → every section, whole
//   GET /api/sync?routes=3-109,3-110  → …and the per-shape evidence for those routes
//
// STATELESS. No cursor, no conditional response, nothing remembered about who asked: every request
// gets the complete answer. It is lists of route ids — a few KB — so there is nothing worth the
// machinery that used to economise it, and a client cannot end up holding a cursor the server no
// longer recognises.
//
// `routes` is the one parameter, and it widens the answer rather than narrowing it: the routes a
// client has expanded, whose per-shape evidence rides this same response (see SyncShapes).
//
// One held batch answers every request inside its window — see syncBatch. Its build time goes on the
// wire so a client can ask again exactly when it expires rather than on a beat of its own.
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
