import { getTramData } from "../util";

export async function GET(request: Request) {
  return getTramData(request);
}
