import { Route } from "@/types/gtfs";
import { StatusDot } from "../components/StatusDot";
import { useIsOverflowing } from "../components/util";
import { Icon } from "../route-icon";
import { getName } from "./format";
import { RouteVariant } from "./types";

// A variant sub-route button. Its own component so each gets its own
// overflow ref (hooks can't run in a loop) and hover-triggered marquee label.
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
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();

  const { trip } = variant;
  const { trip_headsign } = trip;
  const { route_type } = route;

  const name = getName(route_type, trip_headsign);

  return (
    <button
      type="button"
      onClick={onSelect}
      className="group flex w-full items-center gap-1 rounded px-2 py-1 text-left text-xs text-text hover:bg-hover"
    >
      <Icon route={route} size="sm" suffix={suffix} />
      <span
        ref={ref}
        className="relative flex-1 w-0 overflow-hidden whitespace-nowrap text-ellipsis group-hover:text-clip"
      >
        <span className={`marquee${overflowing ? " animate" : ""}`}>{name}</span>
      </span>
      <StatusDot shapeIds={variant.shapeIds} liveShapeIds={liveShapeIds} />
    </button>
  );
}
