import { getBody } from "./feed";

export async function GET(request: Request) {
  const body = await getBody(request.method);
  return new Response(body, {
    headers: { "Content-Type": "application/json" },
  });
}
