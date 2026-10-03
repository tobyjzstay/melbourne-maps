import {
  Agency,
  Calendar,
  CalendarDate,
  Level,
  Pathway,
  Route,
  Shape,
  GtfsStop,
  StopTime,
  Transfer,
  Trip,
} from "@/types/gtfs";
import { Filename } from "./parser";
import { validateAgency } from "./validators/agency";
import { validateCalendar } from "./validators/calendar";
import { validateCalendarDates } from "./validators/calendar-dates";
import { validateLevels } from "./validators/levels";
import { validatePathways } from "./validators/pathways";
import { validateRoutes } from "./validators/routes";
import { validateShapes } from "./validators/shapes";
import { validateStopTimes } from "./validators/stop-times";
import { validateStops } from "./validators/stops";
import { validateTransfers } from "./validators/transfers";
import { validateTrips } from "./validators/trips";

// ─── Dispatcher ───────────────────────────────────────────────────────────────

export type ValidationMap = {
  [Filename.Agency]: Agency[];
  [Filename.Calendar]: Calendar[];
  [Filename.CalendarDates]: CalendarDate[];
  [Filename.Levels]: Level[];
  [Filename.Pathways]: Pathway[];
  [Filename.Routes]: Route[];
  [Filename.Shapes]: Shape[];
  [Filename.Stops]: GtfsStop[];
  [Filename.StopTimes]: StopTime[];
  [Filename.Transfers]: Transfer[];
  [Filename.Trips]: Trip[];
};

export function validate(filename: string, data: unknown[]): void {
  switch (filename) {
    case Filename.Agency:
      return validateAgency(data as Agency[]);
    case Filename.Calendar:
      return validateCalendar(data as Calendar[]);
    case Filename.CalendarDates:
      return validateCalendarDates(data as CalendarDate[]);
    case Filename.Levels:
      return validateLevels(data as Level[]);
    case Filename.Pathways:
      return validatePathways(data as Pathway[]);
    case Filename.Routes:
      return validateRoutes(data as Route[]);
    case Filename.Shapes:
      return validateShapes(data as Shape[]);
    case Filename.Stops:
      return validateStops(data as GtfsStop[]);
    case Filename.StopTimes:
      return validateStopTimes(data as StopTime[]);
    case Filename.Transfers:
      return validateTransfers(data as Transfer[]);
    case Filename.Trips:
      return validateTrips(data as Trip[]);
    default:
      console.warn(`Unknown filename: ${filename}`);
  }
}

// ─── Generic assertion helpers ────────────────────────────────────────────────
// Each helper iterates every item in `data` and checks the given key.
// When optional = false (default), an undefined/null value warns.
// When optional = true, undefined/null is silently skipped.

export function assertText<T>(data: T[], key: keyof T, optional = false): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (typeof value !== "string" || value.trim() === "") {
      console.warn(
        `Expected non-empty string for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertUniqueId<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  const seen = new Set<unknown>();
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (seen.has(value)) {
      console.warn(
        `Duplicate value for "${String(key)}": ${JSON.stringify(value)}`,
      );
    }
    seen.add(value);
  }
}

// For numeric enums, Object.values() includes both the string keys (from the
// reverse mapping) and the numeric values. Filter to numbers only.
export function assertEnum<T>(
  data: T[],
  key: keyof T,
  enumObj: object,
  optional = false,
): void {
  const valid = new Set<unknown>(
    Object.values(enumObj).filter((v) => typeof v === "number"),
  );
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (!valid.has(value)) {
      console.warn(
        `Invalid enum value for "${String(key)}": ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertFloat<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (typeof value !== "number" || isNaN(value as number)) {
      console.warn(
        `Expected number for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertNonNegativeFloat<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (
      typeof value !== "number" ||
      isNaN(value as number) ||
      (value as number) < 0
    ) {
      console.warn(
        `Expected non-negative number for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertNonNegativeInteger<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (
      typeof value !== "number" ||
      !Number.isInteger(value as number) ||
      (value as number) < 0
    ) {
      console.warn(
        `Expected non-negative integer for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertPositiveInteger<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (
      typeof value !== "number" ||
      !Number.isInteger(value as number) ||
      (value as number) <= 0
    ) {
      console.warn(
        `Expected positive integer for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertLatitude<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    const n = value as number;
    if (typeof value !== "number" || isNaN(n) || n < -90 || n > 90) {
      console.warn(
        `Expected latitude in [-90, 90] for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertLongitude<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    const n = value as number;
    if (typeof value !== "number" || isNaN(n) || n < -180 || n > 180) {
      console.warn(
        `Expected longitude in [-180, 180] for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertUrl<T>(data: T[], key: keyof T, optional = false): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    try {
      new URL(value as string);
    } catch {
      console.warn(
        `Invalid URL for "${String(key)}": ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertTimezone<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (
      typeof value !== "string" ||
      !Intl.supportedValuesOf("timeZone").includes(value as string)
    ) {
      console.warn(
        `Invalid IANA timezone for "${String(key)}": ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertLanguageCode<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (!/^[a-z]{2}(-[A-Z]{2})?$/.test(value as string)) {
      console.warn(
        `Invalid BCP-47 language code for "${String(key)}": ${JSON.stringify(value)}`,
      );
    }
  }
}

// GTFS date strings are YYYYMMDD (e.g. "20240101"). Hours > 23 are valid in
// GTFS for times that roll past midnight, so time format is \d+:MM:SS.
export function assertDateString<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (!/^\d{8}$/.test(value as string)) {
      console.warn(
        `Expected YYYYMMDD date string for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

export function assertTime<T>(data: T[], key: keyof T, optional = false): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (!/^\d+:\d{2}:\d{2}$/.test(value as string)) {
      console.warn(
        `Expected HH:MM:SS time for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}

// Color is a 6-digit hex string without a leading "#". An empty string is valid
// per the GTFS spec (defaults to white for route_color, black for route_text_color).
export function assertColor<T>(
  data: T[],
  key: keyof T,
  optional = false,
): void {
  for (const item of data) {
    const value = item[key];
    if (value == null) {
      if (!optional) console.warn(`Missing required field "${String(key)}"`);
      continue;
    }
    if (value !== "" && !/^[0-9A-Fa-f]{6}$/.test(value as string)) {
      console.warn(
        `Expected 6-digit hex color for "${String(key)}", got: ${JSON.stringify(value)}`,
      );
    }
  }
}
