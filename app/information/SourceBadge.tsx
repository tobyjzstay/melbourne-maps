import { TramFront } from "lucide-react";
import { Icon } from "../components/Icon";
import { Status, StatusDot } from "../components/StatusDot";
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

  let color;
  let icon;

  switch (source) {
    case Source.TramTracker:
      color = "text-live";
      icon = <Icon icon={TramFront} />;
      break;
    case Source.RealTime:
      color = "text-live";
      icon = (
        <span className="mr-1">
          <StatusDot status={Status.LIVE} />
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
