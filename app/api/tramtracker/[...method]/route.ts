export const dynamic = "force-dynamic";

import { TT_METHODS } from "@/app/api/tramtracker/ws3";
import { getTimestamp } from "@/app/lib/timestamp";
import cache from "memory-cache";

// A thin, typed proxy over the TramTracker REST service: the path after /api/tramtracker is the
// upstream web method and its arguments, unchanged — /api/tramtracker/GetRouteStopsByRoute/70 hits
// GetRouteStopsByRoute/70. Responses are the raw `responseObject`, typed in @/types/tramtracker.
//
// The point is to keep every endpoint we've verified reachable and typed, whether or not the app
// currently uses it, so exploring one is a URL rather than a code change. The app's own opinionated
// endpoints (/run, /stop, /stop-info, /stop-names) sit alongside as static segments, which Next.js
// matches ahead of this catch-all.
//
// Deliberately NOT a blind pass-through: only the methods in TT_METHODS dispatch, with their arity
// checked. An open proxy would let a caller reach any upstream path (and spend our device token on it),
// and would forward junk arguments that TramTracker answers with an opaque 500.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ method: string[] }> },
) {
  const segments = (await params).method ?? [];
  const [name, ...args] = segments;
  const entry = name ? TT_METHODS[name] : undefined;
  if (!entry)
    return Response.json(
      {
        error: `Unknown method: ${name ?? "(none)"}`,
        methods: Object.keys(TT_METHODS),
      },
      { status: 404 },
    );
  if (args.length !== entry.arity)
    return Response.json(
      { error: `${name} takes ${entry.arity} argument(s), got ${args.length}` },
      { status: 400 },
    );

  const key = `tramtracker:proxy:${segments.join("/")}`;
  const hit = cache.get(key);
  if (hit !== null) return Response.json(hit);
  try {
    const data = await entry.call(args);
    cache.put(key, data, entry.ttlMs);
    return Response.json(data);
  } catch (error) {
    // Upstream answers a bad argument with a 500 and an opaque body, so surface it as a 502 with the
    // message rather than letting it read as our own failure.
    console.error(
      getTimestamp(),
      "TramTracker proxy failed for",
      segments.join("/"),
      error,
    );
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }
}
