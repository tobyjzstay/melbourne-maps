// Audits the TramTracker wire types (types/tramtracker/) against what the live service returns.
//
// There is no upstream schema or documentation — every type was derived by sampling responses — so the
// only way to know a type is still right is to ask the service. This fetches one sample per endpoint
// through our own proxy (app/api/tramtracker/[...method]) and diffs the declared fields against the
// wire, reporting three kinds of drift:
//   • declared but absent — we describe a field the service no longer sends
//   • extra on wire       — the service sends a field we don't type
//   • type mismatch       — e.g. a field we call `string` came back null
//
//   pnpm check:tramtracker-types [--base http://localhost:3000] [--json]
//
// Requires the dev server (or any deployment) to be running. Exits non-zero on any drift.
//
// Sampling caveat: nullability can only be observed, never proven. A field typed `string | null`
// because one sample was null stays correct; a field typed `string` that is *sometimes* null will pass
// here until a null happens to be sampled. Treat a clean run as "no drift seen", not "types proven".

import { readdirSync, readFileSync } from "node:fs";

const args = process.argv.slice(2);
const base =
  args[args.indexOf("--base") + 1]?.startsWith("http") &&
  args.includes("--base")
    ? args[args.indexOf("--base") + 1]
    : "http://localhost:3000";
const asJson = args.includes("--json");

// Brace-balanced scan with comments stripped: a one-line type declaration, or a ";" inside a comment,
// both derail a naive regex (they silently merge one type's fields into the next).
const TYPES_DIR = "types/tramtracker";
const source = readdirSync(TYPES_DIR)
  .filter((file) => file.endsWith(".ts"))
  .map((file) => readFileSync(`${TYPES_DIR}/${file}`, "utf8"))
  .join("\n")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\/\/[^\n]*/g, "");

const declared = new Map<string, Map<string, string>>();
for (const match of source.matchAll(/export type (\w+) = \{/g)) {
  let depth = 0;
  let index = match.index + match[0].length - 1;
  let end = index;
  for (; index < source.length; index++) {
    if (source[index] === "{") depth++;
    else if (source[index] === "}") {
      depth--;
      if (!depth) {
        end = index;
        break;
      }
    }
  }
  const body = source.slice(match.index + match[0].length, end);
  declared.set(
    match[1],
    new Map(
      [...body.matchAll(/(\w+)\??:\s*([^;\n]+)/g)].map((field) => [
        field[1],
        field[2].trim(),
      ]),
    ),
  );
}

// One representative call per endpoint. Stops/routes chosen to be busy, so optional fields show up.
const CASES: [path: string, typeName: string, isArray: boolean][] = [
  ["GetRouteSummaries", "TtRouteSummary", true],
  ["GetDestinationsForAllRoutes", "TtRouteDestination", true],
  ["GetDestinationsForRoute/70", "TtRouteDestinations", true],
  ["GetMainRoutesForStop/3704", "TtStopRoute", true],
  ["GetRouteStopsByRoute/70", "TtRouteStopDetail", true],
  ["GetListOfStopsByRouteNoAndDirection/70/true", "TtDirectionStop", true],
  ["GetPlatformStopsByRouteAndDirection/70/true", "TtPlatformStop", true],
  ["GetStopInformation/3704", "TtStopInformation", true],
  [
    "GetNextPredictedRoutesCollection/3001/0/false",
    "TtNextPredictedRoute",
    true,
  ],
  ["GetNextPredictedArrivalTimeAtStopsForTramNo/2015", "TtTramRun", false],
  ["GetStopsAndRoutesUpdatesSince/2026-08-01", "TtUpdatesSince", false],
];

const wireKind = (value: unknown): string =>
  value === null
    ? "null"
    : Array.isArray(value)
      ? "array"
      : typeof value === "string" && /^\/Date\(/.test(value)
        ? "DotNetDate"
        : typeof value;

const accepts = (declaredType: string, actual: string): boolean => {
  const parts = declaredType
    .replace(/\[\]/g, "")
    .split("|")
    .map((part) => part.trim());
  if (actual === "array") return declaredType.includes("[]");
  if (actual === "null") return parts.includes("null");
  if (actual === "DotNetDate")
    return parts.includes("DotNetDate") || parts.includes("string");
  if (actual === "object") return parts.some((part) => /^Tt|^\{/.test(part));
  return parts.includes(actual);
};

type Report = { path: string; problems: string[]; rows: number; type: string };

async function main() {
  const reports: Report[] = [];

  for (const [path, typeName, isArray] of CASES) {
    const fields = declared.get(typeName);
    if (!fields) {
      reports.push({
        type: typeName,
        path,
        rows: 0,
        problems: [`type is not declared under ${TYPES_DIR}/`],
      });
      continue;
    }
    const response = await fetch(`${base}/api/tramtracker/${path}`);
    if (!response.ok) {
      reports.push({
        type: typeName,
        path,
        rows: 0,
        problems: [`proxy returned ${response.status}`],
      });
      continue;
    }
    const body = await response.json();
    const rows = (isArray ? body : [body]) as Record<string, unknown>[];
    const problems: string[] = [];
    const seen = new Set<string>();
    // Union the fields across rows: a nullable field is only visible on the row that happens to be null.
    for (const row of rows.slice(0, 40)) {
      for (const [key, value] of Object.entries(row ?? {})) {
        seen.add(key);
        const declaredType = fields.get(key);
        if (!declaredType) {
          problems.push(`extra on wire: ${key} (${wireKind(value)})`);
          continue;
        }
        const actual = wireKind(value);
        if (!accepts(declaredType, actual))
          problems.push(`${key}: declared ${declaredType}, got ${actual}`);
      }
    }
    for (const key of fields.keys())
      if (!seen.has(key)) problems.push(`declared but absent: ${key}`);
    reports.push({
      type: typeName,
      path,
      rows: rows.length,
      problems: [...new Set(problems)],
    });
  }

  const failed = reports.filter((report) => report.problems.length);
  if (asJson) {
    console.log(JSON.stringify({ base, reports }, null, 2));
  } else {
    for (const report of reports) {
      if (report.problems.length) {
        console.log(`FAIL ${report.type}  (${report.path})`);
        for (const problem of report.problems) console.log(`       ${problem}`);
      } else {
        console.log(
          `ok   ${report.type.padEnd(24)} ${declared.get(report.type)!.size} fields vs ${report.rows} live row(s)`,
        );
      }
    }
    console.log(
      failed.length
        ? `\n${failed.length} type(s) drifted from the live service`
        : `\nno drift: every declared field matches the live response`,
    );
  }
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
