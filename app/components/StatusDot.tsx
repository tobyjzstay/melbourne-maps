type StatusDotProps = {
  className?: string;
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

  const live = shapeIds.some((id) => liveShapeIds.has(id));
  const active = shapeIds.some((id) => activeShapeIds?.has(id));

  if (live) {
    if (active) {
      status = Status.LIVE;
    } else {
      status = Status.UNSCHEDULED;
    }
  } else {
    if (active) {
      status = Status.SCHEDULED;
    } else {
      status = Status.INACTIVE;
    }
  }

  const { className, title } = getStatusClassName(status);

  if (status === Status.LIVE) {
    return (
      <span title={title} className="relative flex h-1.5 w-1.5 shrink-0 items-center justify-center">
        <span className="absolute inset-0 rounded-full bg-emerald-400 opacity-75 animate-ping" />
        <span className="relative h-1.5 w-1.5 rounded-full bg-emerald-400" />
      </span>
    );
  }
  return <span title={title} className={`shrink-0 h-1.5 w-1.5 rounded-full ${className}`} />;
}

function getStatusClassName(status: Status): StatusDotProps {
  switch (status) {
    case Status.LIVE:
      // pulsing green dot for live vehicles with glow
      return { title: "Live" };
    case Status.SCHEDULED:
      return { className: "bg-emerald-400", title: "Scheduled" };
    case Status.UNSCHEDULED:
      return { className: "bg-amber-400", title: "Unscheduled" };
    case Status.INACTIVE:
      return { className: "bg-zinc-400", title: "Inactive" };
  }
}
