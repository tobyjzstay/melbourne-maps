import { getActiveShapeData } from "../util";

export async function GET(request: Request) {
  return getActiveShapeData(request);
}
