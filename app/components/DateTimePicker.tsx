import { History, X } from "lucide-react";
import type { ArchiveCoverage } from "../hooks/useHistory";
import { Icon } from "./Icon";
import { IconButton } from "./IconButton";

// Pick a past instant out of the tram archive (debug only): in the map's filter header (HistoryPicker
// drives the app's clock) and on the debug pages, each of which holds its own instant.
//
// A native datetime-local input: it gives date, time, keyboard entry and a picker on every platform, and
// `min`/`max` clamp it to what the archive holds.

/** epoch ms → the `YYYY-MM-DDTHH:mm` a datetime-local input wants, in the browser's timezone. */
export function toInstantInputValue(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

export function DateTimePicker({
  at,
  setAt,
  coverage,
  label = "Show a past instant",
  clearLabel = "Back to live",
  className = "",
}: {
  at: number | null;
  className?: string;
  clearLabel?: string;
  coverage: ArchiveCoverage;
  /** For the accessible name: the map, or one debug page. */
  label?: string;
  setAt: (at: number | null) => void;
}) {
  // Empty means "live"; anything else is local time, as the control shows it.
  const onChange = (value: string) => {
    if (!value) return setAt(null);
    const parsed = Date.parse(value);
    setAt(Number.isNaN(parsed) ? null : parsed);
  };

  return (
    <div className={`flex min-w-0 items-center gap-1 ${className}`}>
      <label className="relative flex min-h-8 min-w-0 flex-1 items-center rounded bg-ptv-black-20">
        <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
          <Icon className={at == null ? "opacity-50" : ""} icon={History} />
        </span>
        <input
          aria-label={label}
          className="min-w-0 w-full cursor-pointer self-stretch bg-transparent pl-8 pr-2 text-sm outline-none compact:text-xs"
          disabled={!coverage}
          max={coverage ? toInstantInputValue(coverage.to) : undefined}
          min={coverage ? toInstantInputValue(coverage.from) : undefined}
          onChange={(event) => onChange(event.target.value)}
          // Minutes: boards are read every ~2 minutes, so seconds would be false precision.
          step={60}
          title={
            coverage
              ? `${label}. Archived ${new Date(coverage.from).toLocaleString()} – ${new Date(coverage.to).toLocaleString()}.`
              : "No archive on this machine"
          }
          type="datetime-local"
          value={at == null ? "" : toInstantInputValue(at)}
        />
      </label>
      {at != null && (
        <IconButton label={clearLabel} onClick={() => setAt(null)}>
          <Icon icon={X} />
        </IconButton>
      )}
    </div>
  );
}
