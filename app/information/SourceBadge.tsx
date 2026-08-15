import { Status, StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { EstimateFields } from "./types";

enum Source {
  TramTracker = "tramTRACKER",
  RealTime = "Real-time",
  Scheduled = "Scheduled",
}

export function SourceBadge({ rows }: { rows: EstimateFields[] }) {
  if (rows.length === 0) return null;

  const source = rows.some((row) => row.estimatedTt != null)
    ? Source.TramTracker
    : rows.some((r) => r.estimated != null || r.estimatedPtv != null)
      ? Source.RealTime
      : Source.Scheduled;

  let className;
  let icon;

  switch (source) {
    case Source.TramTracker:
      className = "text-live font-semibold";
      break;
    case Source.RealTime:
      className = "text-live";
      icon = <StatusDot status={Status.LIVE} />;
      break;
    default:
    case Source.Scheduled:
      className = "text-scheduled";
      icon = null;
      break;
  }

  return (
    <span className={cn("flex items-center gap-1", className)}>
      {icon}
      {source}
    </span>
  );
}
