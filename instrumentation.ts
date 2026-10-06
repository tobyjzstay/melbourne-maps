// Runs once when a Next.js server instance starts. Everything the server can know without being asked
// is started here, so the first client to arrive finds it already known rather than paying to discover
// it: the GTFS-R vehicle position poller, the warm loops for every other live source (see keep-warm),
// and a one-off warm of the static track blobs.
export async function register() {
  // Node.js runtime only — these use server-side timers and env-configured
  // upstream URLs; skip the Edge runtime bundle.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startPolling } = await import("@/app/api/gtfs/vehiclepositions/feed");
  startPolling();

  // The rest of the live picture, which until now only ever refreshed because someone asked for it and
  // so was cold for whoever asked first. Each source owns its own loop and its own cadence — this only
  // says "start" — so adding one is a change in that module rather than to a list kept over here.
  const [sweep, alerts, ptv, delays, scheduled] = await Promise.all([
    import("@/app/api/tram-sweep"),
    import("@/app/api/gtfs/servicealerts/feed"),
    import("@/app/api/gtfs/servicealerts/ptv"),
    import("@/app/api/gtfs/tripupdates/feed"),
    import("@/app/api/scheduled-positions"),
  ]);
  sweep.startSweepPolling();
  alerts.startAlertPolling();
  ptv.startDisruptionPolling();
  delays.startDelayPolling();
  scheduled.startScheduledPolling();

  // Warm the track blobs into cache at startup so the FIRST client request is instant. Rail otherwise
  // pays a slow whole-of-Victoria Overpass query on its first hit; tram reads its blob. These are static
  // (7-day cache), so a one-time warm — not a repeating poll like vehicles — is all that's needed.
  // Fire-and-forget: never block startup, and a missing blob just falls through to a live build.
  void import("@/app/api/osmtracks")
    .then((m) => m.getTramTrackBlob())
    .catch(() => {});
  void import("@/app/api/osmrail")
    .then((m) => m.getRailTrackBlob())
    .catch(() => {});

  // The route half of the search index. Building it merges every route's shapes into its variants,
  // which is a few seconds of work over the whole network — fine once a day, not fine in front of
  // whoever happens to type the first query. Same one-off warm as the blobs above; the stop half is
  // left cold because it is an order of magnitude cheaper to build.
  void import("@/app/api/search")
    .then((m) => m.warmSearchIndex("route"))
    .catch(() => {});
}
