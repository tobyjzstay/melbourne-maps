import { History, X } from "lucide-react";
import React from "react";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";
import type { ArchiveCoverage } from "../useHistory";

// Pick a past instant out of the tram archive. Debug only, in both places it is used: the map's filter
// header (see HistoryPicker, which drives the whole app's clock) and the debug pages, which each hold
// their own instant since they are separate documents with no shared state.
//
// A native datetime-local input rather than a custom calendar. It is the one control that already gives a
// date, a time, keyboard entry and a picker on every platform, and `min`/`max` clamp it to what the
// archive actually holds so an out-of-range moment can't be chosen in the first place. A debug tool is
// exactly where the native control's rough edges are worth its correctness.

/** epoch ms → the `YYYY-MM-DDTHH:mm` a datetime-local input wants, in the BROWSER's timezone. */
export function toInstantInputValue(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export function InstantPicker({
  at,
  setAt,
  coverage,
  label = "Show a past instant",
  clearLabel = "Back to live",
  className = "",
}: {
  at: number | null;
  setAt: (at: number | null) => void;
  coverage: ArchiveCoverage;
  /** What this picker governs, for the accessible name — the map, or one debug page. */
  label?: string;
  clearLabel?: string;
  className?: string;
}) {
  // An empty input means "live". Anything else is read as local time, which is what the control shows and
  // what the user means by it — the archive is in UTC and the conversion is Date's.
  const onChange = (value: string) => {
    if (!value) return setAt(null);
    const parsed = Date.parse(value);
    setAt(Number.isNaN(parsed) ? null : parsed);
  };

  return (
    <div className={`flex min-w-0 items-center gap-1 ${className}`}>
      <label className="relative flex min-h-8 min-w-0 flex-1 items-center rounded bg-ptv-black-20">
        <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
          <Icon icon={History} className={at == null ? "opacity-50" : ""} />
        </span>
        <input
          type="datetime-local"
          // Seconds resolution would be false precision: the boards behind a snapshot are read every
          // ~2 minutes, so two instants a few seconds apart are the same reading.
          step={60}
          value={at == null ? "" : toInstantInputValue(at)}
          min={coverage ? toInstantInputValue(coverage.from) : undefined}
          max={coverage ? toInstantInputValue(coverage.to) : undefined}
          onChange={(event) => onChange(event.target.value)}
          disabled={!coverage}
          title={
            coverage
              ? `${label}. Archived ${new Date(coverage.from).toLocaleString()} – ${new Date(coverage.to).toLocaleString()}.`
              : "No archive on this machine"
          }
          aria-label={label}
          className="min-w-0 w-full cursor-pointer self-stretch bg-transparent pl-8 pr-2 text-sm outline-none compact:text-xs"
        />
      </label>
      {at != null && (
        <IconButton onClick={() => setAt(null)} label={clearLabel}>
          <Icon icon={X} />
        </IconButton>
      )}
    </div>
  );
}
