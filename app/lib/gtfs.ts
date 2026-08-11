export function gtfsLocalToUtcIso(
  dateStr: string,
  timeStr: string,
): string | null {
  const parts = timeStr.split(":");
  if (parts.length < 2) return null;
  const hh = parseInt(parts[0], 10);
  const mm = parseInt(parts[1], 10);
  const ss = parseInt(parts[2] ?? "0", 10);
  if (isNaN(hh) || isNaN(mm)) return null;
  const extraDays = Math.floor(hh / 24);
  const h = hh % 24;
  const y = parseInt(dateStr.slice(0, 4), 10);
  const mo = parseInt(dateStr.slice(4, 6), 10);
  const d = parseInt(dateStr.slice(6, 8), 10);
  // Guess: treat the wall-clock time as UTC, then find the Melbourne offset at
  // that instant to correct it (same approach as runpattern.ts on the server).
  const guess = Date.UTC(y, mo - 1, d + extraDays, h, mm, ss);
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: "Australia/Melbourne",
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(
    dtf.formatToParts(new Date(guess)).map((x) => [x.type, x.value]),
  );
  const asUtc = Date.UTC(
    +p.year,
    +p.month - 1,
    +p.day,
    p.hour === "24" ? 0 : +p.hour,
    +p.minute,
    +p.second,
  );
  return new Date(guess - (asUtc - guess)).toISOString();
}
