// Runs once when a Next.js server instance starts. We start the GTFS-R vehicle
// position poller here so the merged feed is kept up to date on the server
// regardless of whether any client is currently requesting it.
export async function register() {
  // Node.js runtime only — the poller uses server-side timers and env-configured
  // upstream URLs; skip the Edge runtime bundle.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const { startPolling } = await import("@/app/api/gtfs/vehiclepositions/feed");
  startPolling();
}
