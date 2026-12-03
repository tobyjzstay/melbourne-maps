export const dynamic = "force-dynamic";

import { registerCache } from "@/app/api/memory-report";
import { TT_METHODS } from "@/app/api/tramtracker/ws3";
import { debugRoutesEnabled } from "@/app/lib/debug-access";
import { getTimestamp } from "@/app/lib/timestamp";
import { cache } from "@/app/api/shared-cache";

// A typed proxy over the TramTracker REST service: the path after /api/tramtracker is the upstream web
// method and its arguments, unchanged (/api/tramtracker/GetRouteStopsByRoute/70). Responses are the raw
// `responseObject`, typed in @/types/tramtracker. Keeps every verified endpoint reachable whether or
// not the app uses it; the app's own endpoints (/run, /stop, …) are static segments Next.js matches
// first.
//
// Not a blind pass-through: only TT_METHODS dispatch, arity checked. An open proxy would spend our
// device token on any upstream path and forward junk arguments TramTracker answers with an opaque 500.
// A debug surface: the app doesn't call it, and every distinct argument is a fresh upstream call.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ method: string[] }> },
) {
  if (!debugRoutesEnabled())
    return Response.json({ error: "Not found" }, { status: 404 });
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
    // Upstream answers a bad argument with an opaque 500; surface it as a 502 so it isn't read as ours.
    console.error(
      getTimestamp(),
      "TramTracker proxy failed for",
      segments.join("/"),
      error,
    );
    return Response.json({ error: (error as Error).message }, { status: 502 });
  }
}

// Sizes for /api/debug/memory.
registerCache("tramtracker-proxy", cache);
