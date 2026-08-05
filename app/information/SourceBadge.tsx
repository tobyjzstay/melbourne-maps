import { TramFront } from "lucide-react";
import { EstimateFields } from "./types";

enum Source {
  TramTracker = "tramTRACKER",
  RealTime = "Real-time",
  Scheduled = "Scheduled",
}

// The board/timeline source badge, by priority over its rows:
//   • tramTRACKER — any row carries a TramTracker estimate;
//   • Real-time   — otherwise, any row has an estimate at all (PTV);
//   • Scheduled   — otherwise (no live data).
export function SourceBadge({ rows }: { rows: EstimateFields[] }) {
  if (rows.length === 0) return null;

  const source = rows.some((row) => row.estimatedTt != null)
    ? Source.TramTracker
    : rows.some((r) => r.estimated != null || r.estimatedPtv != null)
      ? Source.RealTime
      : Source.Scheduled;

  let color;
  let icon;

  switch (source) {
    case Source.TramTracker:
      color = "text-live";
      icon = <TramFront className="size-4 shrink-0" />;
      break;
    case Source.RealTime:
      color = "text-live";
      // TODO: refactor this into a StatusDot component like the one in StatusDot.tsx, so the ping animation is shared.
      icon = (
        <span className="relative flex h-1.5 w-1.5 shrink-0 items-center justify-center mr-1">
          <span className="absolute inset-0 rounded-full bg-emerald-400 opacity-75 animate-ping" />
          <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-400" />
        </span>
      );
      break;
    default:
    case Source.Scheduled:
      color = "text-scheduled";
      icon = null;
      break;
  }

  return (
    <span className={`flex items-center gap-1 ${color}`}>
      {icon}
      {source}
    </span>
  );
}
