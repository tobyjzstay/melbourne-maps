import { Route } from "@/types/gtfs";
import { Marquee } from "../components/Marquee";
import { StatusDot } from "../components/StatusDot";
import { Icon } from "../route-icon";
import { getName } from "./format";
import { RouteVariant } from "./types";

// A variant sub-route button. The label scrolls (marquee) on hover of the row's `.group`.
export function VariantButton({
  route,
  variant,
  suffix,
  liveShapeIds,
  onSelect,
}: {
  route: Route;
  variant: RouteVariant;
  suffix: string;
  liveShapeIds: Set<string>;
  onSelect: () => void;
}) {
  const { trip } = variant;
  const { trip_headsign } = trip;
  const { route_type } = route;

  const name = getName(route_type, trip_headsign);

  return (
    <button
      type="button"
      onClick={onSelect}
      className="group flex w-full items-center gap-1 rounded px-2 py-1 text-left font-semibold text-xs text-text hover:bg-hover"
    >
      <Icon route={route} size="sm" suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      <StatusDot shapeIds={variant.shapeIds} liveShapeIds={liveShapeIds} />
    </button>
  );
}
