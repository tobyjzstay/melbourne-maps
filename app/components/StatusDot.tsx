import { cn } from "../lib/cn";

type StatusDotProps = {
  className?: string;
  title: string;
};

// What a dot can say. Which one a thing gets is decided in one place — statusOf in app/lib/status.ts —
// and the aggregation order lives there too, NOT in this enum's numbering: it used to, the comment
// describing that order disagreed with the actual values, and nothing noticed.
//
//   LIVE        — a GTFS-R position, on a scheduled trip (green, glow)
//   UNSCHEDULED — a live vehicle running something the timetable doesn't have (red, glow)
//   RUNNING     — TramTracker places a vehicle on a scheduled trip (green, hollow ring)
//   SCHEDULED   — no vehicle seen; the timetable says a trip is mid-run (grey)
//
// There is no "nothing today" member. A thing with no live vehicle and nothing running is given no dot
// at all rather than a dim one, so a dot always means something is happening now.
export enum Status {
  UNSCHEDULED,
  LIVE,
  RUNNING,
  SCHEDULED,
}

export function StatusDot({
  status,
  // The glow (ping + pulse) means "a vehicle is reporting its own position" — true for LIVE and
  // UNSCHEDULED, which differ only in whether that vehicle's trip is scheduled, hence the colour.
  // RUNNING is a TramTracker estimate rather than a position, so it stays a still ring; SCHEDULED has
  // no vehicle at all and is a still dot.
  live = status === Status.LIVE || status === Status.UNSCHEDULED,
}: {
  /** null renders nothing. Every producer returns it (see statusOf), so callers need no guard of their
   *  own and "no dot" cannot accidentally become a dim one. */
  status: Status | null;
  live?: boolean;
}) {
  if (status == null) return null;
  const { className, title } = getStatusClassName(status);
  // RUNNING draws as a hollow ring against LIVE's filled, pinging dot — both are green because both mean
  // a vehicle was seen, and the ring says the sighting is a stop board's prediction rather than the
  // vehicle's own fix. Readable at any instant, not only when the ping happens to be mid-frame.
  const ring = status === Status.RUNNING;

  return (
    <span
      title={title}
      // 8px for a finger, 6px for a mouse. The ping layer is inset-0, so it follows this on its own.
      className="relative flex size-2 compact:size-1.5 shrink-0 items-center justify-center m-1"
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
