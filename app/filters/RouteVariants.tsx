import type { Route } from "@/types/route";
import { Direction } from "@/types/gtfs";
import React from "react";
import { Heading } from "../components/Heading";
import { Section } from "../components/Section";
import { Tabs } from "../components/Tabs";
import { getRouteCode } from "../lib/routes";
import {
  isMainShape,
  variantSuffix,
  type VariantKind,
} from "../lib/variants";
import { SelectedContext } from "../map/maps";
import { ShapeDetail, ShapeKind } from "@/types/shape";
import { compareIconText } from "./format";
import { variantStatus } from "./status";
import { Variant } from "./types";
import { VariantButton } from "./VariantButton";
import { makeVariantComparator } from "./variants";

// A route's Outbound/Inbound variant lists. Rendered two ways: inline under an expanded RouteRow on
// desktop/tablet (stacked sections), and as the body of the mobile route-variants drill page (the two
// directions switch via tabs, like the departures board). `drill` picks the page layout — full-bleed, and
// tabs instead of stacked headings. Badge size is NOT one of its jobs any more: a row's badge steps with
// its own text, which is a question about the pointer, not about which page you are on (see
// useRowIconSize).
export function RouteVariants({
  route,
  variants,
  liveShapeIds,
  trackerShapeIds,
  unplacedShapeIds,
  now,
  shapeDetails,
  mainShapeIds,
  onSelectVariant,
  drill = false,
}: {
  drill?: boolean;
  liveShapeIds: Set<string>;
  mainShapeIds: Set<string>;
  now: number;
  onSelectVariant: (variant: Variant) => void;
  route: Route;
  shapeDetails: Map<string, ShapeDetail> | null;
  trackerShapeIds: Set<string>;
  unplacedShapeIds: Set<string>;
  variants: Variant[];
}) {
  // Which variant (if any) is the current selection. Matched against the variant's whole shapeIds set,
  // not just its representative trip's shape_id: PTV reissues one geometry under several shape_ids per
  // service period, and buildVariants collapses those into one row — so the selection can legitimately
  // carry a different id from the same group.
  const { selected } = React.useContext(SelectedContext);
  const selectedShapeId = selected.trip?.shape_id;
  const isSelected = (variant: Variant) =>
    !!selectedShapeId && variant.shapeIds.includes(selectedShapeId);

  // The kind of the VARIANT, which is not always the kind of the shape representing it. A merge group
  // can hold the current main pattern alongside the older ones it merged with (route 6: pat 1777 is
  // is_main, pat 1765 is not, and representativeRank deliberately prefers 1765 as the canonical member
  // whose stop_times cover the group). Asking only the representative then reports "alternative" for a
  // row the badge correctly shows unsuffixed — so ask the same question the badge asks.
  const effectiveKind = (variant: Variant): VariantKind | undefined => {
    if (isMainShape(variant.shapeIds, shapeDetails, mainShapeIds))
      return ShapeKind.Default;
    return variant.trip.shape_id
      ? shapeDetails?.get(variant.trip.shape_id)?.kind
      : undefined;
  };

  const suffixOf = (variant: Variant) =>
    variantSuffix(
      variant.trip.shape_id
        ? shapeDetails?.get(variant.trip.shape_id)?.kind
        : undefined,
      route.type,
      isMainShape(variant.shapeIds, shapeDetails, mainShapeIds),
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

  const renderVariant = (variant: Variant, i: number) => (
    <VariantButton
      detail={
        variant.trip.shape_id
          ? shapeDetails?.get(variant.trip.shape_id)
          : undefined
      }
      drawn={isMainShape(variant.shapeIds, shapeDetails, mainShapeIds)}
      key={variant.trip.shape_id ?? i}
      kind={effectiveKind(variant)}
      onSelect={() => onSelectVariant(variant)}
      route={route}
      selected={isSelected(variant)}
      status={variantStatus(
        variant,
        liveShapeIds,
        trackerShapeIds,
        unplacedShapeIds,
        now,
      )}
      suffix={suffixOf(variant)}
      variant={variant}
    />
  );

  // The label of the tab last chosen (`null` → default to the first section). Falls back to the first
  // section when the label isn't present, so a route with only one direction still renders.
  const [tab, setTab] = React.useState<string | null>(null);

  // Drill page with both directions → switch them via tabs. Inline expansion, or a single-direction route,
  // just stacks the section(s) with a heading each.
  if (drill && sections.length > 1) {
    const active = sections.find((s) => s.label === tab) ?? sections[0];
    return (
      <Section className="px-2 py-1">
        <Tabs
          onChange={setTab}
          tabs={sections.map((s) => ({ key: s.label, label: s.label }))}
          value={active.label}
        />
        <div className="-mx-2">{active.variants.map(renderVariant)}</div>
      </Section>
    );
  }

  return (
    <>
      {sections.map(({ label, variants }) => (
        <Section className={drill ? "px-2 py-1" : "pl-8 pr-2 py-1"} key={label}>
          <Heading>{label}</Heading>
          <div className="-mx-2">{variants.map(renderVariant)}</div>
        </Section>
      ))}
    </>
  );
}
