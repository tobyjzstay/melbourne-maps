export const dynamic = "force-dynamic";

import { getRoutesData } from "@/app/api/util";

// See getRoutesData for why routes are mapped at request time rather than normalised at ingest.
export async function GET(request: Request) {
  return getRoutesData(request);
}
