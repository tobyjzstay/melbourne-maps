import { Route } from "@/types/gtfs";
import { Marquee } from "../components/Marquee";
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
  size = "sm",
}: {
  route: Route;
  variant: Variant;
  suffix: string;
  status: Status;
  onSelect: () => void;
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
      // min-h-8 py-1 (mobile) / md:min-h-6 md:py-0.5 (desktop) — matches every list row.
      className="group flex min-h-8 py-1 md:min-h-6 md:py-0.5 w-full items-center gap-1 rounded px-2 text-left font-semibold text-sm hover:bg-hover md:text-xs"
    >
      <RouteIcon route={route} size={size} suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      <StatusDot status={status} />
    </button>
  );
}
