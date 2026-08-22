import { cn } from "../lib/cn";

type StatusDotProps = {
  className?: string;
  title: string;
};

// Ordered by priority (lowest wins when a row aggregates its variants — see routeStatus):
//   UNSCHEDULED — a vehicle is running but the trip isn't scheduled (amber) — surfaced first so an
//                 off-schedule service stands out at the route level
//   LIVE      — a live vehicle is on a scheduled trip (green + glow)
//   RUNNING   — a scheduled trip is mid-journey but untracked (green, no glow)
//   SCHEDULED — a trip still departs later today (grey)
//   INACTIVE  — nothing more today (dim)
export enum Status {
  UNSCHEDULED,
  LIVE,
  RUNNING,
  SCHEDULED,
  INACTIVE,
}

export function StatusDot({
  status,
  // The glow (ping + pulse) means "a live vehicle is being tracked" — true for LIVE and UNSCHEDULED
  // (both have a real vehicle; they differ only in whether its trip is scheduled, hence the colour).
  // RUNNING has no vehicle, so it stays a still ring; SCHEDULED/INACTIVE are still dots.
  live = status === Status.LIVE || status === Status.UNSCHEDULED,
}: {
  status: Status;
  live?: boolean;
}) {
  const { className, title } = getStatusClassName(status);
  // RUNNING (a scheduled service running now, but no live vehicle) draws as a hollow ring, vs LIVE's
  // filled + pinging dot — "we can see it" reads distinctly from "we infer it" at any instant, not only
  // when the ping happens to be mid-frame. Same green either way.
  const ring = status === Status.RUNNING;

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
      <span
        className={cn(
          "relative size-1.5 rounded-full pl-0.5",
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
    case Status.INACTIVE:
      return { className: "bg-inactive", title: "Inactive" };
  }
}
