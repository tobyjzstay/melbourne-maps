type StatusDotProps = {
  className: string;
  title: string;
};

export enum Status {
  LIVE,
  SCHEDULED,
  UNSCHEDULED,
  INACTIVE,
}

export function StatusDot({
  shapeIds,
  activeShapeIds,
  liveShapeIds,
}: {
  shapeIds: string[];
  activeShapeIds: Set<string> | null;
  liveShapeIds: Set<string>;
}) {
  let status: Status;
  if (!activeShapeIds) status = Status.INACTIVE;
  else if (shapeIds.some((id) => liveShapeIds.has(id))) status = Status.LIVE;
  else if (shapeIds.some((id) => activeShapeIds.has(id))) status = Status.SCHEDULED;
  else status = Status.UNSCHEDULED;

  const { className, title } = getStatusClassName(status);

  return <span title={title} className={`shrink-0 h-1.5 w-1.5 rounded-full ${className}`} />;
}

function getStatusClassName(status: Status): StatusDotProps {
  switch (status) {
    case Status.LIVE:
      // pulsing green dot for live vehicles with glow
      return { className: "bg-emerald-400 animate-pulse shadow-md shadow-emerald-500/50", title: "Live" };
    case Status.SCHEDULED:
      return { className: "bg-emerald-400", title: "Scheduled" };
    case Status.UNSCHEDULED:
      return { className: "bg-amber-400", title: "Unscheduled" };
    case Status.INACTIVE:
      return { className: "bg-zinc-400", title: "Inactive" };
  }
}
