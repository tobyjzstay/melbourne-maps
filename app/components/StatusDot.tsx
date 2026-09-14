import { cn } from "../lib/cn";

type StatusDotProps = {
  className?: string;
  title: string;
};

export enum Status {
  UNSCHEDULED,
  LIVE,
  RUNNING,
  SCHEDULED,
}

export function StatusDot({
  status,
  live = status === Status.LIVE || status === Status.UNSCHEDULED,
}: {
  live?: boolean;
  status: Status | null;
}) {
  if (status == null) return null;

  const { className, title } = getStatusClassName(status);
  const ring = status === Status.RUNNING;

  return (
    <span
      className="relative flex size-2 compact:size-1.5 shrink-0 items-center justify-center m-1"
      title={title}
    >
      {live && (
        <span
          className={cn(
            "absolute inset-0 rounded-full opacity-75 animate-ping",
            className,
          )}
        />
      )}
      <span
        className={cn(
          "relative size-2 compact:size-1.5 rounded-full",
          live && "animate-pulse",
          ring ? "border-[1.5px] border-live" : className,
        )}
      />
    </span>
  );
}

function getStatusClassName(status: Status): StatusDotProps {
  switch (status) {
    case Status.LIVE:
      return { className: "bg-live", title: "Live" };
    case Status.RUNNING:
      return { className: "bg-live", title: "Running" };
    case Status.SCHEDULED:
      return { className: "bg-scheduled", title: "Scheduled" };
    case Status.UNSCHEDULED:
      return { className: "bg-unscheduled", title: "Unscheduled" };
  }
}
