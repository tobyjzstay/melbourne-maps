import {
  getBody,
  getEtag,
  getGzipBody,
} from "@/app/api/gtfs/vehiclepositions/feed";

export async function GET(request: Request) {
  const etag = await getEtag(request.method);
  // no-cache: the browser stores the body but revalidates each poll with If-None-Match, so an unchanged
  // snapshot costs a 304 (~headers, not ~60KB). `Vary` keeps the gzip and identity entries separate.
  const validators = {
    ETag: etag,
    "Cache-Control": "no-cache",
    Vary: "Accept-Encoding",
  };

  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: validators });
  }

  // The gzip body is a shared snapshot compressed once per refresh.
  const acceptsGzip = (request.headers.get("accept-encoding") ?? "")
    .toLowerCase()
    .includes("gzip");
  if (acceptsGzip) {
    const body = await getGzipBody(request.method);
    return new Response(body, {
      headers: {
        "Content-Type": "application/json",
        "Content-Encoding": "gzip",
        ...validators,
      },
    });
  }
  const body = await getBody(request.method);
  return new Response(body, {
    headers: { "Content-Type": "application/json", ...validators },
  });
}
