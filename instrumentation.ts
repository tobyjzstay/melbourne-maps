// Runs once when a Next.js server starts: everything the server can know without being asked starts
// here, so the first client doesn't pay to discover it.
export async function register() {
  // Node.js runtime only: these use server-side timers and env-configured upstream URLs.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startPolling } = await import("@/app/api/gtfs/vehiclepositions/feed");
  startPolling();

  // Each source owns its loop and cadence; this only says "start".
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

  // A daily PTV archive check and rebuild, when GTFS_AUTO_REFRESH=1 (see app/api/gtfs-refresh.ts).
  void import("@/app/api/gtfs-refresh")
    .then((m) => m.startFeedRefresh())
    .catch(() => {});

  // Static track blobs (7-day cache), warmed once so rail's first hit doesn't pay a whole-of-Victoria
  // Overpass query. Fire-and-forget: a missing blob falls through to a live build.
  void import("@/app/api/osmtracks")
    .then((m) => m.getTramTrackBlob())
    .catch(() => {});
  void import("@/app/api/osmrail")
    .then((m) => m.getRailTrackBlob())
    .catch(() => {});

  // The route half of the search index merges every route's shapes into variants, a few seconds' work
  // that shouldn't land on the first query. The stop half is far cheaper, so left cold.
  void import("@/app/api/search")
    .then((m) => m.warmSearchIndex("route"))
    .catch(() => {});
}
