import { debugRoutesEnabled } from "@/app/lib/debug-access";

/** The instant a request is asking about.
 *
 *  Every endpoint that resolves a service day has to answer for a past moment too, or the debug time
 *  picker shows a past map with today's timetable (tram 6015, 20:01 on 11 Sep: matched to its trip,
 *  every row untimed, because its Friday trip was resolved against a Saturday).
 *
 *  Absent, malformed and out-of-range values all mean now, which is what a live caller sends. So does any
 *  value while the debug surfaces are off: a past instant builds a whole day's caches.
 */
export function requestedAt(request: Request): Date | undefined {
  return parseAt(new URL(request.url).searchParams.get("at"));
}

/** For a POSTed body: trip-origins takes a list too long for a query string. */
export function parseAt(value: unknown): Date | undefined {
  if (!debugRoutesEnabled()) return undefined;
  const at = Number(value);
  return Number.isFinite(at) && at > 0 ? new Date(at) : undefined;
}
