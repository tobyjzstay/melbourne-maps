import { Direction, Route } from "@/types/gtfs";
import { ChevronRight } from "lucide-react";
import { Checkbox } from "../components/Checkbox";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { getRouteCode } from "../lib/routes";
import { variantSuffix } from "../lib/variants";
import { RouteIcon } from "../route-icon";
import { ShapeMeta } from "../util";
import { compareIconText, getName } from "./format";
import { routeStatus, variantStatus } from "./status";
import { Variant } from "./types";
import { VariantButton } from "./VariantButton";
import { makeVariantComparator } from "./variants";

type RouteRowProps = {
  route: Route;
  checked: boolean;
  expanded: boolean;
  variants: Variant[];
  liveShapeIds: Set<string>;
  now: number; // wall-clock ms, ticked by Filters — drives each variant's time-aware status dot
  shapeMetaMap: Map<string, ShapeMeta> | null;
  mainShapeIds: Set<string>;
  onToggle: () => void;
  onToggleExpanded: () => void;
  onSelectVariant: (variant: Variant) => void;
  // Mobile only → bigger "md" variant icons (matching the row); tablet + desktop stay "sm".
  mobile?: boolean;
};

export function RouteRow({
  route,
  checked,
  expanded,
  variants,
  liveShapeIds,
  now,
  shapeMetaMap,
  mainShapeIds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
  mobile = false,
}: RouteRowProps) {
  const { route_short_name, route_long_name } = route;

  const name = getName(route.route_type, route_long_name ?? route_short_name);

  const suffixOf = (variant: Variant) =>
    variantSuffix(
      variant.trip.shape_id
        ? shapeMetaMap?.get(variant.trip.shape_id)?.kind
        : undefined,
      route.route_type,
      variant.shapeIds.some((id) => mainShapeIds.has(id)),
    );

  const iconText = (variant: Variant) =>
    (getRouteCode(route) ?? "") + suffixOf(variant);

  const compareVariants = makeVariantComparator();
  const byIcon = (a: Variant, b: Variant) =>
    compareIconText(iconText(a), iconText(b)) || compareVariants(a, b);

  const sections = [
    {
      label: "Outbound",
      variants: variants
        .filter((v) => v.direction === Direction.Outbound)
        .sort(byIcon),
    },
    {
      label: "Inbound",
      variants: variants
        .filter((v) => v.direction === Direction.Inbound)
        .sort(byIcon),
    },
  ].filter(({ variants }) => variants.length > 0);

  return (
    <li>
      {/* min-h-7 → 28px touch target on mobile (min-height wins over max-h-6); md+ keeps the 24px row. */}
      <div className="flex min-h-7 items-center gap-2 rounded px-2 py-1 max-h-6 hover:bg-hover md:min-h-0">
        {variants.length > 0 ? (
          <Checkbox checked={checked} onChange={onToggle} />
        ) : (
          // Spacer aligning variant-less rows' content with the checkboxed ones (same 24/16px box).
          <div className="size-5 shrink-0 md:size-4" aria-hidden />
        )}
        <button
          type="button"
          onClick={onToggleExpanded}
          className="group flex flex-1 cursor-pointer items-center gap-1 text-left"
        >
          <RouteIcon route={route} showNightRoute />
          <Marquee className="w-0 flex-1 font-semibold text-sm md:text-xs">
            {name}
          </Marquee>
          {variants.length > 0 && (
            <div className="flex items-center gap-1">
              <Icon
                icon={ChevronRight}
                control
                className={cn("transition", expanded && "rotate-90")}
              />
              <StatusDot status={routeStatus(variants, liveShapeIds, now)} />
            </div>
          )}
        </button>
      </div>
      {expanded && variants.length > 0 && (
        <div className="pb-1">
          {sections.map(({ label, variants }) => (
            <Section className="pl-8 pr-2 py-1" key={label}>
              <Heading>{label}</Heading>
              <div className="-mx-2">
                {variants.map((variant, i) => (
                  <VariantButton
                    key={variant.trip.shape_id ?? i}
                    route={route}
                    variant={variant}
                    suffix={suffixOf(variant)}
                    status={variantStatus(variant, liveShapeIds, now)}
                    onSelect={() => onSelectVariant(variant)}
                    size={mobile ? "md" : "sm"}
                  />
                ))}
              </div>
            </Section>
          ))}
        </div>
      )}
    </li>
  );
}
