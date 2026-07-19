type StatusDotProps = {
  className?: string;
  title: string;
};

export enum Status {
  LIVE,
  INACTIVE,
}

export function StatusDot({
  shapeIds,
  liveShapeIds,
}: {
  shapeIds: string[];
  liveShapeIds: Set<string>;
}) {
  const status = shapeIds.some((id) => liveShapeIds.has(id)) ? Status.LIVE : Status.INACTIVE;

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
      return { title: "Live" };
    case Status.INACTIVE:
      return { className: "bg-zinc-400", title: "Inactive" };
  }
}
