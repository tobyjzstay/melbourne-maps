/** The instant a request is asking about.
 *
 *  Every endpoint that resolves a SERVICE DAY — which trips run "today", where a run starts, whether a
 *  service is scheduled at all — has to be able to answer for a past moment too, or the debug time
 *  picker shows a map of 11 September with today's timetable behind it. That was tram 6015 at 20:01 on
 *  11 Sep: matched to its trip to twelve seconds and showing every row untimed, because the Services
 *  board resolved its Friday trip against a Saturday.
 *
 *  Absent, malformed and out-of-range values all mean NOW, which is what a live caller sends. The
 *  bound is a sanity check on the parse rather than on history: the archive's own coverage is what
 *  limits how far back anything can actually answer for.
 */
export function requestedAt(request: Request): Date | undefined {
  return parseAt(new URL(request.url).searchParams.get("at"));
}

/** The same, for a POSTed body — trip-origins takes a list too long for a query string. */
export function parseAt(value: unknown): Date | undefined {
  const at = Number(value);
  return Number.isFinite(at) && at > 0 ? new Date(at) : undefined;
}
