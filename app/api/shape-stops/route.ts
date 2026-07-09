import { getShapeStopsData } from "../util";

export async function GET(request: Request) {
  return getShapeStopsData(request);
}
