export const dynamic = "force-dynamic";

import { getData, getFilteredTripData } from "../../util";

// ?trip_id= and ?block_id= are both handled by the shared table filter (TABLE_FILTER_COLUMNS).
export async function GET(request: Request) {
  return getData(request);
}

// POST because hundreds of live vehicles' ids would exceed URL-length limits (HTTP 431) as a GET.
export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    trip_ids?: unknown;
  } | null;
  const ids = Array.isArray(body?.trip_ids)
    ? body.trip_ids.filter(
        (x): x is string => typeof x === "string" && x.length > 0,
      )
    : [];
  return getFilteredTripData(ids);
}
