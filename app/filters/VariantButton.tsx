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
      // min-h-7 → 28px touch target on mobile; md+ reverts to the compact ~24px row. Matches RouteRow etc.
      className="group flex min-h-7 w-full items-center gap-1 rounded px-2 py-1 text-left font-semibold text-sm hover:bg-hover md:min-h-0 md:text-xs"
    >
      <RouteIcon route={route} size={size} suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      <StatusDot status={status} />
    </button>
  );
}
