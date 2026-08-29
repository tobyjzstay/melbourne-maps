import { Route } from "@/types/gtfs";
import { Marquee } from "../components/Marquee";
import { cn } from "../lib/cn";
import { Status, StatusDot } from "../components/StatusDot";
import { IconSize, RouteIcon } from "../route-icon";
import { getName } from "./format";
import { Variant } from "./types";

export function VariantButton({
  route,
  variant,
  suffix,
  status,
  onSelect,
  selected = false,
  size = "sm",
}: {
  route: Route;
  variant: Variant;
  suffix: string;
  status: Status;
  onSelect: () => void;
  // This variant is the current map selection. Unlike the departures/platform rows — which swap the whole
  // panel to their target and so are gone a frame later — the variant list stays on screen beside the
  // details panel on desktop/tablet, so without this there's nothing saying which one you picked.
  selected?: boolean;
  // "md" on the mobile sheet (matches the row's bigger icon), "sm" on tablet + desktop.
  size?: IconSize;
}) {
  const { trip } = variant;
  const { trip_headsign } = trip;
  const { route_type } = route;

  const name = getName(route_type, trip_headsign);

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? "true" : undefined}
      // One list row tall (--list-row-h) + py-1/md:py-0.5 — matches every list row. The selected row
      // holds the same fill hover uses (as SearchBar's keyboard-active row does) — one row at a time, so
      // the only overlap is the row you're already pointing at.
      className={cn(
        "group flex min-h-(--list-row-h) py-1 md:py-0.5 w-full cursor-pointer items-center gap-1 rounded px-2 text-left font-semibold text-sm hover:bg-hover md:text-xs",
        selected && "bg-hover",
      )}
    >
      <RouteIcon route={route} size={size} suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      <StatusDot status={status} />
    </button>
  );
}
