import { validate, ValidationMap } from "./validator";

export enum Filename {
  Agency = "agency",
  Calendar = "calendar",
  CalendarDates = "calendar_dates",
  Levels = "levels",
  Pathways = "pathways",
  Routes = "routes",
  Shapes = "shapes",
  Stops = "stops",
  StopTimes = "stop_times",
  Transfers = "transfers",
  Trips = "trips",
}

// Streams one CSV table row-by-row, yielding a coerced object per data line.
// Holds only a single row at a time — the ingest pipeline relies on this to keep
// memory bounded when parsing multi-hundred-MB tables (e.g. bus stop_times.txt).
// Note: does NOT validate (validation needs the full table); parseTable does.
export async function* parseRows(
  filename: Filename,
  lines: AsyncIterable<string>,
): AsyncGenerator<Record<string, unknown>> {
  let headers: (string | null)[] | null = null;
  for await (const line of lines) {
    if (!line.trim()) continue;
    if (headers === null) {
      headers = parseCsvLine(line).map((h) => h.replace(/^﻿/, "").trim());
      continue;
    }
    const datum: Record<string, unknown> = Object.create(null);
    const values = parseCsvLine(line);
    for (let i = 0; i < headers.length; i++) {
      const h = headers[i];
      if (!h) continue;
      datum[h] = coerce(filename, h, values[i]);
    }
    yield datum;
  }
}

export async function parseTable(
  filename: Filename,
  lines: AsyncIterable<string>,
): Promise<ValidationMap[typeof filename]> {
  const parsed: ValidationMap[typeof filename] = [];
  for await (const datum of parseRows(filename, lines))
    parsed.push(datum as never);
  validate(filename, parsed);
  return parsed;
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (quoted && line[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (c === "," && !quoted) {
      result.push(field.trim());
      field = "";
    } else field += c;
  }
  result.push(field.trim());
  return result;
}

export function coerce(
  filename: Filename,
  header: string,
  raw: string,
): unknown {
  const value = raw ?? "";
  switch (filename) {
    case Filename.Agency:
      break;
    case Filename.Calendar:
      if (header === "monday") return int(value);
      if (header === "tuesday") return int(value);
      if (header === "wednesday") return int(value);
      if (header === "thursday") return int(value);
      if (header === "friday") return int(value);
      if (header === "saturday") return int(value);
      if (header === "sunday") return int(value);
      break;
    case Filename.CalendarDates:
      if (header === "exception_type") return int(value);
      break;
    case Filename.Levels:
      if (header === "level_index") return float(value);
      break;
    case Filename.Pathways:
      if (header === "pathway_mode") return int(value);
      if (header === "is_bidirectional") return int(value);
      if (header === "traversal_time") return int(value);
      break;
    case Filename.Routes:
      if (header === "route_type") return int(value);
      break;
    case Filename.Shapes:
      if (header === "shape_pt_lat") return float(value);
      if (header === "shape_pt_lon") return float(value);
      if (header === "shape_pt_sequence") return int(value);
      if (header === "shape_dist_traveled") return float(value);
      break;
    case Filename.Stops:
      if (header === "stop_lat") return float(value);
      if (header === "stop_lon") return float(value);
      if (header === "location_type") return int(value);
      if (header === "wheelchair_boarding") return int(value);
      break;
    case Filename.StopTimes:
      if (header === "stop_sequence") return int(value);
      if (header === "pickup_type") return int(value);
      if (header === "drop_off_type") return int(value);
      if (header === "shape_dist_traveled") return float(value);
      break;
    case Filename.Transfers:
      if (header === "transfer_type") return int(value);
      if (header === "min_transfer_time") return int(value);
      break;
    case Filename.Trips:
      if (header === "direction_id") return int(value);
      if (header === "wheelchair_accessible") return int(value);
      if (header === "bikes_allowed") return int(value);
      break;
  }
  // Empty CSV cell → absent field, consistent with how int() and float() behave.
  return value === "" ? undefined : value;
}

export const int = (v: string) => (v === "" ? undefined : parseInt(v, 10));
const float = (v: string) => (v === "" ? undefined : parseFloat(v));
