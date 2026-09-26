import { Route, RouteType } from "@/types/gtfs";
import { StopInfo } from "@/types/tramtracker";
import React from "react";
import { Heading } from "../components/Heading";
import { IconBadge } from "../components/IconBadge";
import { Section } from "../components/Section";
import { iconKey, orderIcons } from "../lib/icon-order";
import { BOX, SIZES, useRowIconSize } from "../components/RouteIcon";
import { MAX_LIST_ROWS } from "./useResizableSecondary";

const GRID_GAP = 4;

// The connecting RAILWAY STATIONS at this stop, as GTFS parent-station ids. Badged ahead of the routes:
// at a tram stop outside a station, the interchange itself is the useful thing to see — `info.trains`
// lists the lines calling there, which says which station only if you already know the network.
export function connectionStations(info: StopInfo | null): string[] {
  return info?.stations ?? [];
}

// The connecting routes served at this stop, resolved to Route objects. Exported so callers can tell
// whether there are any before rendering a tab.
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
  // Unordered here — orderIcons does the sorting, so Connections and a disruption's Affected grid put
  // the same badges in the same places.
  return [...resolve(trams), ...resolve(trains), ...resolve(buses)];
}

// The connecting services TramTracker names that no GTFS route answers to (bus 340). Badged with the
// routes, but as plain badges — there is nothing to open. Exported alongside the two above so a caller
// counting cells counts these too.
export function connectionUnmatched(
  info: StopInfo | null,
): { number: string; routeType: RouteType }[] {
  return info?.unmatched ?? [];
}

export function Connections({
  info,
  routeMap,
  bare = false,
}: {
  // `bare` drops the Section/heading and returns just the (scrollable) grid — for use as a merged tab,
  // where the tab label already says "Connections".
  bare?: boolean;
  info: StopInfo | null;
  routeMap: Map<string, Route> | null | undefined;
}) {
  const routes = connectionRoutes(info, routeMap);
  const stations = connectionStations(info);
  const unmatched = connectionUnmatched(info);

  // Through the same ladder the list rows use, so a badge in this grid is the size a badge in a row
  // beside it would be. It asked NEITHER question before — a fixed size while every row badge stepped
  // up for a finger — which is the inconsistency this is fixing, not a new rule. The grid's cell width
  // and row cap below are already derived from it, so they follow.
  const size = useRowIconSize(bare ? "md" : "sm");
  const gridCellWidth = React.useMemo(
    () => Math.ceil(BOX.width * SIZES[size]),
    [size],
  );

  if (routes.length === 0 && stations.length === 0 && unmatched.length === 0)
    return null;

  // Grouped by mode, stations leading their group — see orderIcons. IconBadge draws (and handles the
  // click on) either kind, the same component the disruptions grid uses, so a station or a route reads
  // and behaves identically wherever it appears.
  const cells = orderIcons(routes, stations, unmatched).map((entry) => (
    <IconBadge entry={entry} key={iconKey(entry)} size={size} />
  ));
  const columns = `repeat(auto-fill, minmax(${gridCellWidth}px, 1fr))`;
  // Cap at MAX_LIST_ROWS icon-rows, then scroll — the same cap in every layout (see Platforms). One row
  // is a route icon (BOX.height * the size scale) plus the inter-row gap.
  const maxHeight =
    MAX_LIST_ROWS * BOX.height * SIZES[size] + (MAX_LIST_ROWS - 1) * GRID_GAP;

  return bare ? (
    <div
      // content-start: a grid defaults to align-content:stretch, which would inflate the auto rows and
      // spread the icons apart — pack them to the top instead.
      // overflow-x-hidden: overflow-y-auto alone lets the x-axis compute to auto and show a spurious
      // horizontal scrollbar; clip it.
      // 8px trailing space (bare tab only), matching the other lists (StopTimeline / ServicesBoard).
      className="grid content-start gap-1 overflow-y-auto overflow-x-hidden"
      data-snap-list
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
