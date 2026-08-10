import { Route } from "@/types/gtfs";
import { Marquee } from "../components/Marquee";
import { Status, StatusDot } from "../components/StatusDot";
import { RouteIcon } from "../route-icon";
import { getName } from "./format";
import { Variant } from "./types";

export function VariantButton({
  route,
  variant,
  suffix,
  status,
  onSelect,
}: {
  route: Route;
  variant: Variant;
  suffix: string;
  status: Status;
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
      className="group flex w-full items-center gap-1 rounded px-2 py-1 text-left font-semibold text-xs hover:bg-hover"
    >
      <RouteIcon route={route} size="sm" suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      <StatusDot status={status} />
    </button>
  );
}
