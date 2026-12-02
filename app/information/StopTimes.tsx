import { ReactNode } from "react";
import { cn } from "../lib/cn";
import { hhmm } from "./format";

// One estimate is shown: TramTracker when available, otherwise PTV. The scheduled time is struck through
// beside it when the formatted HH:MM differs (not rounded minutes, so seconds can't strike an identical
// time). `dot` sits between the two, so it reads as qualifying this departure.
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
  // TramTracker semibold, PTV real-time regular green, scheduled/passed grey. A passed stop can keep its last
  // TramTracker estimate (the sweep holds a run's estimates after the tram has been): history, so semibold
  // for its source but grey like every passed time, not green as if still due.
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
      {/* Fixed width, ~1px over the widest (semibold ≈ 36px) time, so the status dot lines up across rows
          whatever the estimate's weight. */}
      <span className={cn("min-w-[38px] text-right", timeClass)}>
        {hhmm(estimated ?? scheduled!)}
      </span>
    </span>
  );
}
