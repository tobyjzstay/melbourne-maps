import {
  getBody,
  getEtag,
  getGzipBody,
} from "@/app/api/gtfs/vehiclepositions/feed";

export async function GET(request: Request) {
  const etag = await getEtag(request.method);
  // no-cache = the browser may store the body but MUST revalidate each poll (sending If-None-Match); on a
  // match we return 304 with no body, so an unchanged snapshot costs ~headers not ~60KB. `Vary` keeps the
  // gzip and identity cache entries separate.
  const validators = {
    ETag: etag,
    "Cache-Control": "no-cache",
    Vary: "Accept-Encoding",
  };

  // Client already holds this snapshot — skip the body entirely.
  if (request.headers.get("if-none-match") === etag) {
    return new Response(null, { status: 304, headers: validators });
  }

  // Serve gzip to clients that accept it (the body is a shared snapshot compressed once per refresh);
  // fall back to the identity body otherwise.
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
