import { TramFront } from "lucide-react";
import { Icon } from "../components/Icon";
import { hhmm } from "./format";

// Renders a schedule + its live estimate for one row. A single estimate is shown —
// TramTracker when available, otherwise PTV. The scheduled time is struck through beside
// it whenever its displayed HH:MM differs from the estimate's (compared on formatted HH:MM,
// not rounded minutes, so seconds rounding can't strike a time identical to the estimate).
export function StopTimes({
  scheduled,
  estimatedTt,
  estimatedPtv,
  passed,
}: {
  scheduled: string | null;
  estimatedTt: string | null | undefined;
  estimatedPtv: string | null | undefined;
  passed?: boolean;
}) {
  const estimated = estimatedTt ?? estimatedPtv ?? null;
  if (!scheduled && !estimated) return null;
  const isDelayed =
    estimated != null &&
    scheduled != null &&
    hhmm(estimated) !== hhmm(scheduled);
  return (
    <span className="flex shrink-0 items-center gap-1 text-right text-xs leading-none tabular-nums">
      {isDelayed && scheduled != null && (
        <span className="text-inactive line-through">{hhmm(scheduled)}</span>
      )}
      {estimatedTt != null ? (
        <>
          <Icon icon={TramFront} className="text-live" />
          <span className="text-live">{hhmm(estimated ?? scheduled!)}</span>
        </>
      ) : (
        <span
          className={
            passed
              ? "text-inactive"
              : estimated
                ? "text-live"
                : "text-scheduled"
          }
        >
          {hhmm(estimated ?? scheduled!)}
        </span>
      )}
    </span>
  );
}
