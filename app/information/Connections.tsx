import { Route } from "@/types/gtfs";
import { StopInfo } from "@/types/tramtracker";
import React from "react";
import { Heading } from "../components/Heading";
import { Section } from "../components/Section";
import { routeZOrder } from "../lib/z-index";
import { BOX, RouteIcon, SIZES } from "../route-icon";
import { MAX_LIST_ROWS } from "./useResizableSecondary";

// gap-1 between grid rows/cols, in px.
const GRID_GAP = 4;

// The connecting routes served at this stop (trams, then trains, then buses), resolved to Route objects
// and ordered like the map. Exported so callers can tell whether there are any before rendering a tab.
export function connectionRoutes(
  info: StopInfo | null,
  routeMap: Map<string, Route> | null | undefined,
): Route[] {
  if (!info) return [];
  const { buses, trains, trams } = info;
  const resolve = (ids: string[]) =>
    ids
      .map((id) => routeMap?.get(id))
      .filter((route): route is Route => !!route);
  return [...resolve(trams), ...resolve(trains), ...resolve(buses)].sort(
    (a, b) => routeZOrder(a.route_id) - routeZOrder(b.route_id),
  );
}

export function Connections({
  info,
  routeMap,
  bare = false,
}: {
  info: StopInfo | null;
  routeMap: Map<string, Route> | null | undefined;
  // `bare` drops the Section/heading and returns just the (scrollable) grid — for use as a merged tab,
  // where the tab label already says "Connections".
  bare?: boolean;
}) {
  const routes = connectionRoutes(info, routeMap);

  const size = React.useMemo(() => (bare ? "md" : "sm"), [bare]);
  const gridCellWidth = React.useMemo(
    () => Math.ceil(BOX.width * SIZES[size]),
    [size],
  );

  if (routes.length === 0) return null;

  const cells = routes.map((route) => (
    <RouteIcon key={route.route_id} route={route} size={size} />
  ));
  const columns = `repeat(auto-fill, minmax(${gridCellWidth}px, 1fr))`;
  // Cap at MAX_LIST_ROWS icon-rows, then scroll — the same cap in every layout (see Platforms). One row
  // is a route icon (BOX.height * the size scale) plus the inter-row gap.
  const maxHeight =
    MAX_LIST_ROWS * BOX.height * SIZES[size] + (MAX_LIST_ROWS - 1) * GRID_GAP;

  return bare ? (
    <div
      data-snap-list
      // content-start: a grid defaults to align-content:stretch, which would inflate the auto rows and
      // spread the icons apart — pack them to the top instead.
      // overflow-x-hidden: overflow-y-auto alone lets the x-axis compute to auto and show a spurious
      // horizontal scrollbar; clip it.
      // 8px trailing space (bare tab only), matching the other lists (StopTimeline / ServicesBoard).
      className="grid content-start gap-1 overflow-y-auto overflow-x-hidden"
      style={{
        gridTemplateColumns: columns,
        maxHeight,
        paddingBottom: "8px",
      }}
    >
      {cells}
    </div>
  ) : (
    <Section>
      <Heading>Connections</Heading>
      <div
        className="grid gap-1 overflow-y-auto overflow-x-hidden"
        style={{ gridTemplateColumns: columns, maxHeight }}
      >
        {cells}
      </div>
    </Section>
  );
}
