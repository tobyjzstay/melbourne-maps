export const dynamic = "force-dynamic";

import { memoryReport } from "@/app/api/memory-report";

// Process memory, the V8 heap, and what each cache and long-lived map holds. Debug only (see proxy.ts).
export async function GET() {
  return Response.json(memoryReport());
}
