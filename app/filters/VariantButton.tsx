import type { Route } from "@/types/route";
import type { ShapeDetail } from "@/types/shape";
import type { VariantKind } from "../lib/variants";
import React from "react";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { Marquee } from "../components/Marquee";
import { cn } from "../lib/cn";
import { StatusDot } from "../components/StatusDot";
import { Status } from "../lib/status";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { getName } from "./format";
import { Variant } from "./types";

export function VariantButton({
  route,
  variant,
  suffix,
  status,
  onSelect,
  detail,
  drawn,
  kind,
  selected = false,
}: {
  /** The representative shape's metadata, for the debug chip. */
  detail?: ShapeDetail;
  /** Whether isMainShape() draws this variant by default (debug chip). */
  drawn?: boolean;
  /** The variant's kind, which can differ from `detail.kind` (see effectiveKind in RouteVariants).
   *  Debug chip only. */
  kind?: VariantKind;
  onSelect: () => void;
  route: Route;
  // The current map selection. The variant list stays beside the details panel on desktop/tablet, so this
  // is what says which one you picked.
  selected?: boolean;
  status: Status | null;
  suffix: string;
  variant: Variant;
}) {
  // One step under the route row above, at either density (useRowIconSize follows the pointer, not
  // `drill`).
  const iconSize = useRowIconSize("sm");
  const { debugMode } = React.useContext(MapSettingsContext);
  const { trip } = variant;
  const { trip_headsign } = trip;
  const { type } = route;

  const name = getName(type, trip_headsign);

  return (
    <button
      aria-current={selected ? "true" : undefined}
      className={cn(
        "group flex min-h-(--list-row-h) py-1 compact:py-0.5 w-full cursor-pointer items-center gap-1 rounded px-2 text-left font-semibold text-sm hover:bg-hover compact:text-xs",
        selected && "bg-hover",
      )}
      onClick={onSelect}
      // One list row tall (--list-row-h) plus padding, like every list row. Selected holds the hover
      // fill, as SearchBar's keyboard-active row does.
      type="button"
    >
      <RouteIcon route={route} size={iconSize} suffix={suffix} />
      <Marquee className="w-0 flex-1">{name}</Marquee>
      {/* Debug chip (development + debug mode), showing three easily conflated flags side by side.
          `kind`: the classification (main | depot | other; main includes a short working whose stops are
          a tail of the busiest shape's). `M`: shapes.is_main, the busiest shape for this route+direction.
          `L`: mainLine, what the map draws (is_main, same pattern as the busiest, or a manual override,
          spread across the merged variant). They disagree often: 445 shapes are kind=main without
          is_main. */}
      {process.env.NODE_ENV === "development" && debugMode && detail && (
        <span
          className="shrink-0 font-mono text-[10px] leading-none text-ptv-mid-grey"
          title={`variant kind=${kind ?? detail.kind}  (representative shape: kind=${detail.kind} is_main=${detail.isMain} pattern=${detail.pattern})  mainLine=${detail.mainLine ?? false}  drawn-by-default=${drawn ?? false}  trips=${detail.trips}`}
        >
          {kind ?? detail.kind}
          {detail.isMain ? " M" : ""}
          {detail.mainLine ? " L" : ""}
          {drawn ? " ●" : ""}
        </span>
      )}
      <StatusDot status={status} />
    </button>
  );
}
