import { getData, getFilteredTripData } from "../../util";

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tripId = searchParams.get("trip_id");
  if (tripId) return getFilteredTripData(tripId.split(",").map((s) => s.trim()).filter(Boolean));
  return getData(request);
}
