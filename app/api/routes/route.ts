export const dynamic = "force-dynamic";

import { getRoutesData } from "@/app/api/util";

// The app's own routes endpoint: every route in the app's shape, or just the ones named by ?route_id=.
// See getRoutesData for why these are mapped at request time rather than normalised at ingest.
export async function GET(request: Request) {
  return getRoutesData(request);
}
