import { Feed } from "@/types/feed";
import { RouteType } from "@/types/gtfs";
import { ChevronLeft } from "lucide-react";
import React from "react";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { Summary } from "../components/Summary";
import { shapeBounds } from "../lib/geo";
import { MODES } from "../lib/modes";
import { getRouteCode } from "../lib/routes";
import {
  LiveShapesContext,
  RouteStatusContext,
  MapContext,
  SelectedContext,
  TrackerShapesContext,
  SyncShapesContext,
  UnplacedShapesContext,
} from "../map/maps";
import { RouteIcon } from "../components/RouteIcon";
import { SheetContext } from "../SheetContext";
import { DisruptedRoutesContext } from "../hooks/useDisruptions";
import { setOpenRoutes } from "../hooks/useSync";
import { bestStatus } from "../lib/status";
import { getFitPadding } from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { FilterHeader } from "./FilterHeader";
import { compareIconText, getName } from "./format";
import { groupKey, isReplacementBus, NO_NETWORK_FEEDS } from "./groups";
import { pickRepresentative } from "../lib/route-group";
import { Mode } from "./Mode";
import { RouteRow } from "./RouteRow";
import { RouteVariants } from "./RouteVariants";
import { RouteGroup, Variant } from "./types";
import { buildVariants } from "./variants";
import type { ShapeDetail } from "@/types/shape";
import { useNow } from "../hooks/useClock";

// `bare` drops the floating card so the responsive shell can place the content in a side panel (tablet) or
// bottom sheet (mobile). The navigation state (`openMode` + `openRoute`, both single-open) is owned by
// ResponsiveLayout so it survives a resize. `drillIn` shows the open mode, then the open route's variants, as
// drill pages with a back arrow: on mobile, and on any panel too short to expand into (ten collapsed headers
// are 480px; see STACK_MIN_HEIGHT in useLayoutMode).
export function Filters({
  bare = false,
  drillIn = false,
  openMode,
  onOpenMode,
  openRoute,
  onOpenRoute,
  searchFocused = false,
  searchSlotRef,
}: {
  bare?: boolean;
  drillIn?: boolean;
  onOpenMode: (feed: Feed | null) => void;
  onOpenRoute: (routeId: string | null) => void;
  openMode: Feed | null;
  openRoute: string | null;
  // Owned by ResponsiveLayout: the search is one instance moved between layouts (see SearchPortal), so its
  // focus can't live in whichever panel hosts it. Read here to raise the sheet and give the results room.
  searchFocused?: boolean;
  // Where to place that search on mobile; absent in layouts that host it elsewhere.
  searchSlotRef?: (element: HTMLDivElement | null) => void;
}) {
  const {
    map,
    routeMap,
    shapeDetails,
    ensureRouteShapes,
    shapesMap,
    hiddenIds,
    setHiddenIds,
    mainShapeIds,
  } = React.useContext(MapContext);
  // Its own context, since it changes as vehicles come and go and only the status dots care.
  const polledLiveShapeIds = React.useContext(LiveShapesContext);
  const routeStatus = React.useContext(RouteStatusContext);
  const polledTrackerShapeIds = React.useContext(TrackerShapesContext);
  const polledUnplacedShapeIds = React.useContext(UnplacedShapesContext);
  // The poll covers the modes drawn, sync the routes open; a variant dot wants both, unioned once here.
  const syncShapes = React.useContext(SyncShapesContext);
  const { liveShapeIds, trackerShapeIds, unplacedShapeIds } = React.useMemo(
    () => ({
      liveShapeIds: new Set([...polledLiveShapeIds, ...syncShapes.gtfsr]),
      trackerShapeIds: new Set([
        ...polledTrackerShapeIds,
        ...syncShapes.tracker,
      ]),
      unplacedShapeIds: new Set([
        ...polledUnplacedShapeIds,
        ...syncShapes.unplaced,
      ]),
    }),
    [
      polledLiveShapeIds,
      polledTrackerShapeIds,
      polledUnplacedShapeIds,
      syncShapes,
    ],
  );
  const disruptedRoutes = React.useContext(DisruptedRoutesContext);
  const { networkModes, tramTrack, update, toggle } =
    React.useContext(MapSettingsContext);
  const { setSelected } = React.useContext(SelectedContext);
  const sheetCtx = React.useContext(SheetContext);
  // Focusing the in-sheet (mobile) search raises the sheet to full so the results have room
  // (SheetContext.raise, a no-op elsewhere).

  React.useEffect(() => {
    if (searchFocused) sheetCtx.raise();
  }, [searchFocused, sheetCtx]);
  // While searching, the results take over the sheet. Keyed on the search being in this panel
  // (searchSlotRef), not drillIn: a short desktop drills but hosts the search in the floating card.
  const searchOpen = !!searchSlotRef && searchFocused;

  // A route with no shape draws nothing and has nothing to expand, so it is dropped from the list and its
  // mode's all/some/none checkbox. Null until the routes land, read as "don't filter yet" rather than an
  // empty panel.
  const routeIdsWithShapes = React.useMemo(() => {
    if (!routeMap) return null;
    const ids = new Set<string>();
    for (const route of routeMap.values())
      if (route.hasShape) ids.add(route.id);
    return ids;
  }, [routeMap]);

  // Replacement buses are exempt: most have no shape but they're real services, listed in their own mode.
  const routes = React.useMemo(() => {
    if (!routeMap) return [];
    const list = Array.from(routeMap.values()).filter(
      (r) =>
        !routeIdsWithShapes ||
        routeIdsWithShapes.has(r.id) ||
        isReplacementBus(r),
    );
    return list.sort((a, b) =>
      compareIconText(getRouteCode(a) ?? "", getRouteCode(b) ?? ""),
    );
  }, [routeMap, routeIdsWithShapes]);

  // Group routes by feed (route.feed, else route_type), collapsing duplicate route_ids into one RouteGroup
  // per feed (see groupKey). `routes` is sorted, so first-seen order holds.
  const groupsByFeed = React.useMemo(() => {
    const m = new Map<string, RouteGroup[]>();
    const byKey = new Map<string, RouteGroup>();
    for (const route of routes) {
      const feed = route.feed ?? String(route.type);
      const key = groupKey(route, routeMap);
      let group = byKey.get(key);
      if (!group) {
        byKey.set(key, (group = { key, route, memberIds: [] }));
        let list = m.get(feed);
        if (!list) m.set(feed, (list = []));
        list.push(group);
      }
      group.memberIds.push(route.id);
      // Named after the member most partitions agree with, not whichever sorted first.
      group.route = pickRepresentative(
        group.memberIds.map((id) => routeMap?.get(id) ?? route),
        (member) => member.longName ?? "",
      );
    }
    return m;
    // routeMap as well as routes: groupKey unions over the WHOLE map (see app/lib/route-group.ts), so
    // the grouping is a function of both. `routes` is derived from routeMap, so this adds no renders.
  }, [routes, routeMap]);

  // route_id → group key. A group is keyed by identity, not one id (bus 742 is four route_ids), so anything
  // naming a single route_id (a shape's meta, an information-panel badge) finds its row through here.
  const routeToGroup = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const groups of groupsByFeed.values())
      for (const group of groups)
        for (const id of group.memberIds) m.set(id, group.key);
    return m;
  }, [groupsByFeed]);

  // Through routeToGroup, so opening a route by its own id lands on the right row even when it isn't the id
  // the group displays (see pickRepresentative).
  const openGroupKey = openRoute ? (routeToGroup.get(openRoute) ?? null) : null;

  // Advances every status dot's "upcoming / running now", across midnight too, without a reload.
  const now = useNow(30_000);
  const toggleNetwork = (id: string) =>
    update((s) => {
      const next = new Set(s.networkModes);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { networkModes: next };
    });
  // A mode's checkbox is a true parent of its route checkboxes (all/some/none), so hiddenIds is the one
  // source of truth.
  const setRoutesShown = (routeIds: string[], shown: boolean) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (shown) routeIds.forEach((id) => next.delete(id));
      else routeIds.forEach((id) => next.add(id));
      return next;
    });

  // Rows for the routes whose shapes have been fetched; a route's variants come from its own handful of
  // shapes.
  const variantsByGroup = React.useMemo(() => {
    const byGroup = new Map<string, Variant[]>();
    if (!shapesMap || shapeDetails.size === 0) return byGroup;
    const detailsByGroup = new Map<string, Map<string, ShapeDetail>>();
    for (const [shapeId, detail] of shapeDetails) {
      const key = routeToGroup.get(detail.routeId);
      if (!key) continue;
      let group = detailsByGroup.get(key);
      if (!group) detailsByGroup.set(key, (group = new Map()));
      group.set(shapeId, detail);
    }
    for (const [key, details] of detailsByGroup)
      byGroup.set(
        key,
        buildVariants([...details.values()], shapesMap, details),
      );
    return byGroup;
  }, [shapeDetails, shapesMap, routeToGroup]);

  // So a row can tell "no variants" from "not asked yet".
  const loadedGroups = React.useMemo(() => {
    const keys = new Set<string>();
    for (const detail of shapeDetails.values()) {
      const key = routeToGroup.get(detail.routeId);
      if (key) keys.add(key);
    }
    return keys;
  }, [shapeDetails, routeToGroup]);

  // Fetch a route's shapes when its row is opened, and name those routes to the sync poll: variant dots are
  // per shape, which the vehicle poll only covers for modes shown. They ride the next sync response (see
  // setOpenRoutes).
  React.useEffect(() => {
    if (!openRoute) {
      setOpenRoutes([]);
      return;
    }
    const group = routeToGroup.get(openRoute);
    const members = group
      ? (groupsByFeed
          .get(routeMap?.get(openRoute)?.feed ?? "")
          ?.find((candidate) => candidate.key === group)?.memberIds ?? [
          openRoute,
        ])
      : [openRoute];
    setOpenRoutes(members);
    void ensureRouteShapes(members);
  }, [openRoute, routeToGroup, groupsByFeed, routeMap, ensureRouteShapes]);

  // The panel's surface: the floating card on desktop and tablet, nothing on mobile (the BottomSheet supplies
  // it). Shared by the loading and loaded returns. The card sizes to its content (no h-full) up to
  // PANEL_MAX_HEIGHT, then the list scrolls; a stretched tablet card was 876px of mostly empty glass. Only a
  // selection fills the tablet slot (see useResizableSecondary).
  const shell = (children: React.ReactNode) =>
    bare ? (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
      </div>
    ) : (
      <Panel
        className="pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden"
        flow
      >
        {children}
      </Panel>
    );

  // Still loading: show the surface and the header rather than nothing (on desktop the card is this
  // component's own Panel, so returning null left a bare map). FilterHeader needs none of the route data.
  //
  // Held until the shaped route ids are in too: each mode checkbox is all/some/none over routes with a shape,
  // so without them every box renders unticked over a map already drawing those modes.
  if (!map || routes.length === 0)
    return shell(<FilterHeader drillIn={drillIn} onCollapseAll={() => {}} />);

  // If every member is shown, hide them all; otherwise show them all, so a partly hidden group snaps back on.
  const toggleGroup = (memberIds: string[]) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      const allShown = memberIds.every((id) => !next.has(id));
      if (allShown) memberIds.forEach((id) => next.add(id));
      else memberIds.forEach((id) => next.delete(id));
      return next;
    });

  // Single-open. A drilling panel always opens the route's page; otherwise toggle the inline expansion. Takes
  // the group, not an id: openRoute may hold a member id a badge asked for, and re-tapping the open row must
  // close it either way.
  const toggleExpanded = (group: RouteGroup) =>
    onOpenRoute(drillIn || openGroupKey !== group.key ? group.route.id : null);

  const selectVariant = (variant: Variant) => {
    if (!map || !shapesMap) return;
    const { shape_id } = variant.trip;
    if (!shape_id) return;
    // The row was built from this variant, so the lazy fetch needn't re-derive its group (see
    // Selected.variantShapeIds).
    setSelected({ trip: variant.trip, variantShapeIds: variant.shapeIds });
    const shapes = shapesMap.get(shape_id);
    if (shapes) {
      const bounds = shapeBounds(shapes);
      // Defer one frame: setSelected swaps the sheet to the shorter details view, which republishes its mid
      // height; fitting now would use the taller filters height and float the shape above the panel (see
      // getFitPadding).
      if (bounds)
        requestAnimationFrame(() =>
          map.fitBounds(bounds, { padding: getFitPadding() }),
        );
    }
    // A shape not yet loaded is fitted by useSelection once its geometry arrives.
  };

  // Closes the mode and route accordions only; must not touch hiddenIds, or it would re-check every route the
  // user filtered out.
  const collapseAll = () => {
    onOpenRoute(null);
    onOpenMode(null);
  };

  // A boolean, not the alerts: /api/sync states which route ids have an active one, and the text is fetched
  // when a panel opens (see useSelectionDisruptions).
  const groupDisrupted = (group: RouteGroup): boolean =>
    group.memberIds.some((id) => disruptedRoutes.has(id));

  // One row per RouteGroup; its checkbox drives every member route_id.
  const renderRow = (group: RouteGroup) => (
    <RouteRow
      checked={group.memberIds.every((id) => !hiddenIds.has(id))}
      disrupted={groupDisrupted(group)}
      // Drilling panels open the route's page instead of expanding inline.
      expanded={drillIn ? false : openGroupKey === group.key}
      key={group.key}
      liveShapeIds={liveShapeIds}
      loaded={loadedGroups.has(group.key)}
      mainShapeIds={mainShapeIds}
      now={now}
      onSelectVariant={selectVariant}
      onToggle={() => toggleGroup(group.memberIds)}
      onToggleExpanded={() => toggleExpanded(group)}
      route={group.route}
      shapeDetails={shapeDetails}
      // The server's dot for the group, the strongest over its member routes (see SyncSections.routes), until
      // the group's shapes arrive and per-variant dots take over.
      syncStatus={bestStatus(
        group.memberIds.map((id) => routeStatus.get(id) ?? null),
      )}
      trackerShapeIds={trackerShapeIds}
      unplacedShapeIds={unplacedShapeIds}
      variants={variantsByGroup.get(group.key) ?? []}
    />
  );

  const routeRows = (groups: RouteGroup[]) => (
    // px-2 is the content inset; the inner <ul> bleeds back out (-mx-2) so each row's hover fill reaches
    // toward the panel edge.
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-1">
      <ul className="-mx-2">{groups.map(renderRow)}</ul>
    </div>
  );

  // Drill-in: the open mode as a full page, if there is one.
  const drilled =
    drillIn && openMode
      ? (MODES.find((m) => m.feed === openMode) ?? null)
      : null;
  // A level deeper: the drilled route's variants page.
  const drilledGroup =
    drilled && openGroupKey
      ? ((groupsByFeed.get(drilled.feed) ?? []).find(
          (g) => g.key === openGroupKey,
        ) ?? null)
      : null;

  const body = drilledGroup ? (
    <>
      {/* Route-variants drill page: route icon + name, back to the mode page, variants below. */}
      <Summary className="items-center">
        <RouteIcon route={drilledGroup.route} showNightRoute size="xl" />
        <Marquee
          auto
          className="min-w-0 flex-1 text-lg compact:text-base font-semibold"
        >
          {getName(
            drilledGroup.route.type,
            drilledGroup.route.longName ?? drilledGroup.route.shortName,
          )}
        </Marquee>
        <IconButton label="Back" onClick={() => onOpenRoute(null)}>
          <Icon icon={ChevronLeft} />
        </IconButton>
      </Summary>
      {/* Sheet peek boundary: this header is the summary shown at the smallest snap. */}
      <div aria-hidden data-snap="peek" />
      <div
        className="flex-1 overflow-y-auto px-2"
        data-snap-list
        style={bare ? { paddingBottom: "4px" } : undefined}
      >
        <RouteVariants
          drill
          liveShapeIds={liveShapeIds}
          mainShapeIds={mainShapeIds}
          now={now}
          onSelectVariant={selectVariant}
          route={drilledGroup.route}
          shapeDetails={shapeDetails}
          trackerShapeIds={trackerShapeIds}
          unplacedShapeIds={unplacedShapeIds}
          variants={variantsByGroup.get(drilledGroup.key) ?? []}
        />
      </div>
    </>
  ) : drilled ? (
    <>
      {/* Mode page: pictogram + name (like the route-variant header) with the mode's routes below. Back sits
          on the right, matching the details panel. */}
      <Summary className="items-center">
        {drilled.image && (
          // A CSS-masked SVG tinted via backgroundColor, which next/image can't do.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            alt=""
            className="vehicle-pictogram size-8 shrink-0 select-none"
            src={`/pictograms/${drilled.image}.svg`}
            style={{ backgroundColor: drilled.color }}
          />
        )}
        <span className="min-w-0 flex-1 truncate text-lg compact:text-base font-semibold">
          {drilled.label}
        </span>
        <IconButton label="Back" onClick={() => onOpenMode(null)}>
          <Icon icon={ChevronLeft} />
        </IconButton>
      </Summary>
      {/* Sheet peek boundary: this header is the summary shown at the smallest snap. */}
      <div aria-hidden data-snap="peek" />
      <div
        className="flex-1 overflow-y-auto px-2"
        data-snap-list
        style={bare ? { paddingBottom: "4px" } : undefined}
      >
        {(() => {
          const groups = groupsByFeed.get(drilled.feed) ?? [];
          return groups.length > 0 ? (
            routeRows(groups)
          ) : (
            <p className="px-4 py-2 text-sm text-subheading compact:text-xs">
              Loading…
            </p>
          );
        })()}
      </div>
    </>
  ) : (
    <>
      <FilterHeader drillIn={drillIn} onCollapseAll={collapseAll} />
      {/* Mobile: the search sits above the peek marker so it stays visible at the smallest snap. */}
      {drillIn && searchSlotRef && (
        <div className="flex min-h-0 w-full flex-col" ref={searchSlotRef} />
      )}
      {/* Sheet peek boundary: the header (+ mobile search) is the summary shown at the smallest snap. */}
      {bare && <div aria-hidden data-snap="peek" />}
      {/* The single scroll region: an expanded mode renders all its routes in flow here (see Mode). px-2
          insets it; mode headers bleed back out (-mx-2). data-snap-list: the sheet reads its scrollHeight for
          the "full" snap. Hidden while the in-sheet search is open. */}
      {!searchOpen && (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2"
          data-snap-list
          style={bare ? { paddingBottom: "8px" } : undefined}
        >
          {MODES.map((mode) => {
            const modeGroups = groupsByFeed.get(mode.feed) ?? [];
            // The parent counts only routes with a checkbox (variant-less ones can't be toggled and would peg
            // it at indeterminate), using each group's own checked state so parent and children can't
            // disagree. Asked of the shaped route ids rather than loaded variants, which most modes haven't
            // fetched.
            const toggleableGroups = modeGroups.filter((g) =>
              routeIdsWithShapes
                ? g.memberIds.some((id) => routeIdsWithShapes.has(id))
                : true,
            );
            const shownCount = toggleableGroups.filter((g) =>
              g.memberIds.every((id) => !hiddenIds.has(id)),
            ).length;
            const allShown =
              toggleableGroups.length > 0 &&
              shownCount === toggleableGroups.length;
            const someShown = shownCount > 0;
            const modeRouteIds = toggleableGroups.flatMap((g) => g.memberIds);
            // Disabled when no routes are left to act on, keeping the checked state so disabling doesn't
            // visually uncheck it.
            const nothingToToggle = toggleableGroups.length === 0;
            return (
              <Mode
                checked={allShown}
                count={modeGroups.length}
                // Drill-in opens the mode page instead, so expanded stays false (chevron pointing right).
                expanded={drillIn ? false : openMode === mode.feed}
                indeterminate={someShown && !allShown}
                key={mode.feed}
                name={mode.label}
                networkActive={networkModes.has(mode.feed)}
                onToggle={() =>
                  onOpenMode(
                    drillIn || openMode !== mode.feed ? mode.feed : null,
                  )
                }
                onToggleAll={() => setRoutesShown(modeRouteIds, !allShown)}
                onToggleNetwork={
                  NO_NETWORK_FEEDS.has(mode.feed)
                    ? undefined
                    : () => toggleNetwork(mode.feed)
                }
                onToggleTrack={
                  mode.feed === String(RouteType.Tram)
                    ? () => toggle("tramTrack")
                    : undefined
                }
                toggleDisabled={nothingToToggle}
                trackActive={
                  mode.feed === String(RouteType.Tram) ? tramTrack : undefined
                }
              >
                {modeGroups.length > 0 ? (
                  routeRows(modeGroups)
                ) : (
                  <p className="px-4 py-2 text-sm text-subheading compact:text-xs">
                    Loading…
                  </p>
                )}
              </Mode>
            );
          })}
        </div>
      )}
    </>
  );

  return shell(body);
}
