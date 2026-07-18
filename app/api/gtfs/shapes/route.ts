import { getData } from "../../util";

export async function GET(request: Request) {
  return getData(request);
}
