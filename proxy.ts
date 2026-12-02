import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { debugRoutesEnabled } from "@/app/lib/debug-access";

// The debug and history surfaces 404 unless enabled (see debugRoutesEnabled).
export function proxy(_request: NextRequest) {
  if (debugRoutesEnabled()) return NextResponse.next();
  return new NextResponse("Not found", { status: 404 });
}

export const config = {
  matcher: [
    "/api/debug/:path*",
    "/api/history/:path*",
    "/debug",
    "/debug/:path*",
  ],
};
