import { ReactNode } from "react";
import { cn } from "../lib/cn";
import { hhmm } from "./format";

// Renders a schedule + its live estimate for one row. A single estimate is shown —
// TramTracker when available, otherwise PTV. The scheduled time is struck through beside
// it whenever its displayed HH:MM differs from the estimate's (compared on formatted HH:MM,
// not rounded minutes, so seconds rounding can't strike a time identical to the estimate).
// `dot` (a status dot) sits between the struck scheduled time and the best time, so it reads as
// qualifying the departure it's shown against.
export function StopTimes({
  scheduled,
  estimatedTt,
  estimatedPtv,
  passed,
  dot,
}: {
  dot?: ReactNode;
  estimatedPtv: string | null | undefined;
  estimatedTt: string | null | undefined;
  passed?: boolean;
  scheduled: string | null;
}) {
  const estimated = estimatedTt ?? estimatedPtv ?? null;
  if (!scheduled && !estimated) return null;
  const isDelayed =
    estimated != null &&
    scheduled != null &&
    hhmm(estimated) !== hhmm(scheduled);
  // TramTracker (per-tram, precise) is emphasised in semibold; PTV real-time is regular green;
  // scheduled/passed stay grey.
  //
  // A PASSED stop can now carry a TramTracker estimate too — the sweep keeps a run's estimates after the
  // tram has been, so the last thing TramTracker said about a stop survives it. That's worth showing, but
  // it is history, not a live prediction: it keeps the semibold that marks it as TramTracker's own number
  // and takes the same grey as every other passed time, rather than reading green as if the tram were
  // still due there.
  const timeClass =
    estimatedTt != null
      ? passed
        ? "text-scheduled font-semibold"
        : "text-live font-semibold"
      : passed
        ? "text-scheduled"
        : estimated
          ? "text-live"
          : "";
  return (
    <span className="flex shrink-0 items-center gap-1 text-right text-sm leading-none tabular-nums compact:text-xs">
      {isDelayed && scheduled != null && (
        <span className="text-scheduled line-through">{hhmm(scheduled)}</span>
      )}
      {dot}
      {/* Fixed-width, right-aligned box with ~1px headroom over the widest (semibold ≈ 36px) time, so
          the box never grows to fit and the status dot to its left lines up vertically across every row
          whatever the estimate's weight. */}
      <span className={cn("min-w-[38px] text-right", timeClass)}>
        {hhmm(estimated ?? scheduled!)}
      </span>
    </span>
  );
}
