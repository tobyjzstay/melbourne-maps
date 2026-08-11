import { cn } from "../lib/cn";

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
  status,
  live = status === Status.LIVE,
}: {
  status: Status;
  live?: boolean;
}) {
  const { className, title } = getStatusClassName(status);

  return (
    <span
      title={title}
      className="relative flex size-1.5 shrink-0 items-center justify-center"
    >
      {live && (
        <span
          className={cn(
            "absolute inset-0 rounded-full opacity-75 animate-ping",
            className,
          )}
        />
      )}
      <span className={cn("relative size-1.5 rounded-full", className)} />
    </span>
  );
}

function getStatusClassName(status: Status): StatusDotProps {
  switch (status) {
    case Status.LIVE:
      return { className: "bg-live", title: "Live" };
    case Status.SCHEDULED:
      return { className: "bg-scheduled", title: "Scheduled" };
    case Status.UNSCHEDULED:
      return { className: "bg-unscheduled", title: "Unscheduled" };
    case Status.INACTIVE:
      return { className: "bg-inactive", title: "Inactive" };
  }
}
