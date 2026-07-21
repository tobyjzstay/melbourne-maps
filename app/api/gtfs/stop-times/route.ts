export const dynamic = "force-dynamic";

import { getStopTimeData } from "@/app/api/util";

export async function GET(request: Request) {
  return getStopTimeData(request);
}
