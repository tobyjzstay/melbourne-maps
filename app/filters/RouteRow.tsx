import { Direction, Route } from "@/types/gtfs";
import { ChevronRight } from "lucide-react";
import { Heading } from "../components/Heading";
import { Section } from "../components/Section";
import { StatusDot } from "../components/StatusDot";
import { useIsOverflowing } from "../components/util";
import { VariantKind, variantSuffix } from "../lib/variants";
import { getRouteCode, Icon } from "../route-icon";
import { compareIconText, getName } from "./format";
import { RouteVariant } from "./types";
import { VariantButton } from "./VariantButton";

type RouteRowProps = {
  route: Route;
  checked: boolean;
  expanded: boolean;
  variants: RouteVariant[];
  liveShapeIds: Set<string>;
  variantKinds: Map<string, VariantKind>;
  mainShapeIds: Set<string>;
  onToggle: () => void;
  onToggleExpanded: () => void;
  onSelectVariant: (variant: RouteVariant) => void;
};

export function RouteRow({
  route,
  checked,
  expanded,
  variants,
  liveShapeIds,
  variantKinds,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  // Must be called here (not in a parent loop) so each row gets its own ref/state.
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();

  const { route_short_name, route_long_name } = route;

  const name = getName(route.route_type, route_long_name ?? route_short_name);

  // Suffix from the shared main set (busiest pattern per direction + overrides) — the same set every
  // other route icon uses, so a variant's suffix here matches its vehicle/panel/departure icon. A
  // variant is main if any of its shapes is in the set (they share a pattern).
  const suffixOf = (v: RouteVariant) =>
    variantSuffix(
      v.trip.shape_id ? variantKinds.get(v.trip.shape_id) : undefined,
      route.route_type,
      v.shapeIds.some((id) => mainShapeIds.has(id)),
    );

  const iconText = (v: RouteVariant) => (getRouteCode(route) ?? "") + suffixOf(v);

  const byIcon = (a: RouteVariant, b: RouteVariant) => {
    const { trip_headsign: aHeadsign = "" } = a.trip;
    const { trip_headsign: bHeadsign = "" } = b.trip;
    return (
      compareIconText(iconText(a), iconText(b)) ||
      aHeadsign.localeCompare(bHeadsign, undefined, { numeric: true }) ||
      b.tripCount - a.tripCount
    );
  };

  const outbound = variants.filter((v) => v.direction === Direction.Outbound).sort(byIcon);
  const inbound = variants.filter((v) => v.direction === Direction.Inbound).sort(byIcon);
  const allShapeIds = variants.flatMap((v) => v.shapeIds);

  return (
    <li>
      <div className="flex items-center gap-2 rounded px-2 py-1 hover:bg-hover">
        {/* No variants means no shapes to draw (e.g. replacement buses), so toggling
            visibility has no effect — drop the checkbox, like the chevron. Keep a
            same-size spacer so the route icon stays aligned with checkboxed rows. */}
        {variants.length > 0 ? (
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              e.stopPropagation();
              onToggle();
            }}
            className="h-4 w-4 shrink-0 accent-accent"
            onClick={(e) => e.stopPropagation()}
          />
        ) : (
          <div className="h-4 w-4 shrink-0" aria-hidden />
        )}
        {/* group here so hovering anywhere on the button triggers the marquee */}
        <button
          type="button"
          onClick={onToggleExpanded}
          className="group flex flex-1 cursor-pointer items-center gap-1 text-left"
        >
          <Icon route={route} showNightRoute />
          <span
            ref={ref}
            className="relative flex-1 w-0 overflow-hidden whitespace-nowrap text-ellipsis group-hover:text-clip text-xs text-text"
          >
            <span className={`marquee${overflowing ? " animate" : ""}`}>{name}</span>
          </span>
          {variants.length > 0 && (
            <div className="flex items-center gap-1">
              <span aria-label={expanded ? "Collapse" : "Expand"} className="shrink-0">
                <ChevronRight className={`size-4 transition ${expanded ? "rotate-90" : ""}`} />
              </span>
              <StatusDot shapeIds={allShapeIds} liveShapeIds={liveShapeIds} />
            </div>
          )}
        </button>
      </div>
      {expanded && variants.length > 0 && (
        <div className="pb-1">
          {(
            [
              { label: "Outbound", items: outbound },
              { label: "Inbound", items: inbound },
            ] as const
          ).map(({ label, items }) =>
            items.length === 0 ? null : (
              <Section className="pl-8 pr-2 py-1" key={label}>
                {/* pl-8 indents the group under the route icon; pr-2 mirrors the row's
                    right inset. The inner list bleeds -mx-2 so each variant's hover fill
                    overflows 8px past its content — the same effect as the route rows. */}
                <Heading>{label}</Heading>
                <div className="-mx-2">
                  {items.map((variant, i) => (
                    <VariantButton
                      key={variant.trip.shape_id ?? i}
                      route={route}
                      variant={variant}
                      suffix={suffixOf(variant)}
                      liveShapeIds={liveShapeIds}
                      onSelect={() => onSelectVariant(variant)}
                    />
                  ))}
                </div>
              </Section>
            ),
          )}
        </div>
      )}
    </li>
  );
}
