// Runs once when a Next.js server instance starts. We start the GTFS-R vehicle
// position poller here so the merged feed is kept up to date on the server
// regardless of whether any client is currently requesting it.
export async function register() {
  // Node.js runtime only — the poller uses server-side timers and env-configured
  // upstream URLs; skip the Edge runtime bundle.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startPolling } = await import("@/app/api/gtfs/vehiclepositions/feed");
  startPolling();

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
}
