export const dynamic = "force-dynamic";

import { getData } from "../../util";

export async function GET(request: Request) {
  return getData(request);
}
