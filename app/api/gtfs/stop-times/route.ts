import { getStopTimeData } from "../../util";

export async function GET(request: Request) {
  return getStopTimeData(request);
}
