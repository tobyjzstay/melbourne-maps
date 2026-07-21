export const dynamic = "force-dynamic";

import { getData } from "@/app/api/util";

export async function GET(request: Request) {
  return getData(request);
}
