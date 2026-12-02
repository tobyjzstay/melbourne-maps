/** Whether the debug and history surfaces are served: always in development, and in production only with
 *  ENABLE_DEBUG_ROUTES=1. They run client-chosen SQL, replay the archive for any instant, and fan out to
 *  upstreams, so a public deployment keeps them off. Read per call so the flag needs no rebuild. */
export function debugRoutesEnabled(): boolean {
  return (
    process.env.NODE_ENV !== "production" ||
    process.env.ENABLE_DEBUG_ROUTES === "1"
  );
}
