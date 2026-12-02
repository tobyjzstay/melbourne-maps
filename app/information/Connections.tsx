import type { Route } from "@/types/route";
import { StationId } from "@/generated/station-ids";
import { RouteId } from "@/generated/route-ids";
import React from "react";
import { Heading } from "../components/Heading";
import { IconBadge } from "../components/IconBadge";
import { Section } from "../components/Section";
import { iconKey, orderIcons } from "../lib/icon-order";
import { BOX, SIZES, useRowIconSize } from "../components/RouteIcon";
import { MAX_LIST_ROWS } from "./useResizableSecondary";

const GRID_GAP = 4;

// A connection id is either a route_id or a station id, in one list (see StopDetail.connections).
// Decided by lookup, not the string's shape; an id that is neither (a route the client hasn't loaded) is
// dropped.
const STATION_IDS = new Set<string>(Object.values(StationId));

// Badged ahead of the routes: at a tram stop outside a station the interchange is the useful thing; the
// train lines only say which station if you already know the network.
export function connectionStations(
  connections: (RouteId | StationId)[] | null,
): StationId[] {
  return (connections ?? []).filter((id): id is StationId =>
    STATION_IDS.has(id),
  );
}

// Exported so callers can tell whether there are any before rendering a tab. Unordered: orderIcons
// sorts, so Connections and a disruption's Affected grid put the same badges in the same places.
export function connectionRoutes(
  connections: (RouteId | StationId)[] | null,
  routeMap: Map<string, Route> | null | undefined,
): Route[] {
  return (connections ?? [])
    .map((id) => routeMap?.get(id))
    .filter((route): route is Route => !!route);
}

export function Connections({
  info,
  routeMap,
  bare = false,
}: {
  // Just the scrollable grid, without the Section/heading, for a merged tab.
  bare?: boolean;
  info: (RouteId | StationId)[] | null;
  routeMap: Map<string, Route> | null | undefined;
}) {
  const routes = connectionRoutes(info, routeMap);
  const stations = connectionStations(info);

  // Through the same ladder the list rows use, so a badge here is the size of one in a row beside it.
  // The cell width and row cap below derive from it.
  const size = useRowIconSize(bare ? "md" : "sm");
  const gridCellWidth = React.useMemo(
    () => Math.ceil(BOX.width * SIZES[size]),
    [size],
  );

  if (routes.length === 0 && stations.length === 0) return null;

  // Grouped by mode, stations leading their group (see orderIcons). IconBadge is the component the
  // disruptions grid uses, so a badge reads and behaves the same everywhere.
  const cells = orderIcons(routes, stations).map((entry) => (
    <IconBadge entry={entry} key={iconKey(entry)} size={size} />
  ));
  const columns = `repeat(auto-fill, minmax(${gridCellWidth}px, 1fr))`;
  // MAX_LIST_ROWS icon rows, then scroll, as in every layout (see Platforms). A row is BOX.height * the
  // size scale plus the gap.
  const maxHeight =
    MAX_LIST_ROWS * BOX.height * SIZES[size] + (MAX_LIST_ROWS - 1) * GRID_GAP;

  return bare ? (
    <div
      // content-start: a grid's default align-content:stretch would inflate the auto rows and spread the
      // icons. overflow-x-hidden: overflow-y-auto alone lets x compute to auto and show a spurious
      // horizontal scrollbar. 8px trailing space, matching StopTimeline / ServicesBoard.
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
