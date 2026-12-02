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

// A route's Outbound/Inbound variant lists: inline under an expanded RouteRow on desktop/tablet (stacked
// sections), or as the mobile drill page (`drill`: full-bleed, directions as tabs). Badge size follows the
// pointer, not the page (see useRowIconSize).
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
  // Matched against the variant's whole shapeIds set: PTV reissues one geometry under several shape_ids
  // per service period, and buildVariants collapses them into one row.
  const { selected } = React.useContext(SelectedContext);
  const selectedShapeId = selected.trip?.shape_id;
  const isSelected = (variant: Variant) =>
    !!selectedShapeId && variant.shapeIds.includes(selectedShapeId);

  // The variant's kind, which isn't always its representative's: a merge group can hold the current main
  // pattern with older ones (route 6: pat 1777 is is_main, but representativeRank prefers 1765, whose
  // stop_times cover the group). Ask the same question the badge asks.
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

  // The last chosen tab's label; null, or a label not present, falls back to the first section.
  const [tab, setTab] = React.useState<string | null>(null);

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
