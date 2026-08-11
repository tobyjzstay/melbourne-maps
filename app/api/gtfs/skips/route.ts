export const dynamic = "force-dynamic";

import { getSkipsData } from "@/app/api/util";

export async function GET(request: Request) {
  return getSkipsData(request);
}
