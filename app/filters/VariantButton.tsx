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
  /** This variant's representative shape metadata — debug chip only (see below). */
  detail?: ShapeDetail;
  /** Whether isMainShape() counts this variant as a default-drawn one — debug chip only. */
  drawn?: boolean;
  /** The VARIANT's kind, which can differ from `detail.kind` (the representative shape's) — see
   *  effectiveKind in RouteVariants. Debug chip only. */
  kind?: VariantKind;
  onSelect: () => void;
  route: Route;
  // This variant is the current map selection. Unlike the departures/platform rows — which swap the whole
  // panel to their target and so are gone a frame later — the variant list stays on screen beside the
  // details panel on desktop/tablet, so without this there's nothing saying which one you picked.
  selected?: boolean;
  status: Status | null;
  suffix: string;
  variant: Variant;
}) {
  // One step under the route row this hangs below, at either density. It used to be keyed on `drill`,
  // which had drifted from what that meant: a short DESKTOP drills, and got the big badge beside small
  // text, while a tall touch tablet does not, and got the small badge beside big text.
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
      // One list row tall (--list-row-h) + py-1/compact:py-0.5 — matches every list row. The selected row
      // holds the same fill hover uses (as SearchBar's keyboard-active row does) — one row at a time, so
      // the only overlap is the row you're already pointing at.
      type="button"
    >
      <RouteIcon route={route} size={iconSize} suffix={suffix} />
      {/* Greyed when nothing in the CURRENT feed runs this path — it exists only in an archived weekly
          feed (see Variant.archived). The name greys rather than the icon, so the route still reads at a
          glance and the row still says which route it belongs to. */}
      <Marquee
        className={cn("w-0 flex-1", variant.archived && "text-ptv-mid-grey")}
      >
        {name}
      </Marquee>
      {/* DEBUG CHIP (development + debug mode). The three main-ness flags are easy to conflate, so they
          are shown side by side: `kind` is the classification (main | depot | other, where main also
          covers a short working whose stops are a TAIL of the busiest shape's); `M` is shapes.is_main,
          the single busiest shape for this route+direction; `L` is mainLine, which is what the map
          actually draws — is_main OR same pattern as the busiest OR a manual override, then spread
          across the whole merged variant. They disagree often: 445 shapes are kind=main without
          is_main, and all 73 depots are trams. */}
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
