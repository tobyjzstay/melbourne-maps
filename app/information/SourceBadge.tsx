import { Loader2 } from "lucide-react";
import { Status, StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { EstimateFields } from "./types";

enum Source {
  TramTracker = "tramTRACKER",
  RealTime = "Real-time",
  Scheduled = "Scheduled",
}

// `loading` = live data hasn't arrived yet (a schedule-first response is showing, or the run pattern is
// still resolving). We render a spinner in the status-dot slot so the badge itself signals "fetching live".
export function SourceBadge({
  rows,
  loading = false,
}: {
  rows: EstimateFields[];
  loading?: boolean;
}) {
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

  // Waiting on live data: a spinner takes the status-dot's place (it sits where the live dot would).
  if (loading) icon = <Loader2 className="size-3 shrink-0 animate-spin" />;

  return (
    <span className={cn("flex items-center gap-1", className)}>
      {icon}
      {source}
    </span>
  );
}
