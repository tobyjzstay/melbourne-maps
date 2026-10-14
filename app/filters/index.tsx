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

// `bare` strips the floating card + positioning so the responsive shell can place the content in a side
// panel (tablet) or bottom sheet (mobile); default (desktop) keeps the left floating Panel.
// The navigation state (`openMode` + `openRoute`, both single-open) is owned by ResponsiveLayout so it's
// shared across layouts and survives a resize. `drillIn` presents the open mode — and then the open route's
// variants — as full drill pages with a back arrow, instead of expanding inline. Set for mobile, and for
// any panel too SHORT to expand into: ten collapsed headers are 480px, so below the vertical breakpoint an
// inline expansion has almost nothing left to show (see STACK_MIN_HEIGHT in useLayoutMode).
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
  // Focus lives in ResponsiveLayout because the search does: it is ONE instance moved between layouts
  // (see SearchPortal), so the flag that says whether it is open cannot live in whichever panel happens
  // to be hosting it. Read here to raise the sheet and to give the results the list's room.
  searchFocused?: boolean;
  // Where to place that search on mobile. Null/absent in the layouts that host it elsewhere.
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
  // Which shapes are live now — its own context, since it changes as vehicles come and go and only the
  // status dots below care (see LiveShapesContext).
  const polledLiveShapeIds = React.useContext(LiveShapesContext);
  const routeStatus = React.useContext(RouteStatusContext);
  const polledTrackerShapeIds = React.useContext(TrackerShapesContext);
  const polledUnplacedShapeIds = React.useContext(UnplacedShapesContext);
  // The poll covers the modes being drawn; sync covers whatever route is open. A variant dot wants
  // both, so the sets are unioned once here rather than at every row.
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
  // The in-sheet search (mobile). Focusing it expands the sheet to full so the results have room — the
  // same "drag up" gesture, done programmatically (SheetContext.raise, a no-op elsewhere).

  React.useEffect(() => {
    if (searchFocused) sheetCtx.raise();
  }, [searchFocused, sheetCtx]);
  // While searching, the results take over the sheet — hide the mode list (and its peek marker) below.
  //
  // Keyed on the search being IN this panel (searchSlotRef), not on drillIn. The two used to coincide
  // because only mobile drilled, but a short viewport drills too — and there the search is in the
  // floating card, so yielding the list to it would blank the filters for a search rendered elsewhere.
  const searchOpen = !!searchSlotRef && searchFocused;

  // Routes that have at least one classified shape — i.e. something to render and
  // expand. Some GTFS routes carry no shapes (empty/defunct routes): they'd show as
  // dead rows with no variants and draw nothing, so drop them from the panel.
  // Replacement buses are exempt — most have no shape_id, but they're real services
  // we want listed (in their own section).
  // Which routes have a shape at all — a fact about the ROUTE, and stated by it (`hasShape`, see
  // types/route.ts). A route with none draws nothing and has no variants to expand, so it is dropped
  // from the list and from its mode's all/some/none checkbox. Working this out used to mean holding the
  // metadata for every shape in the network; it is a flag on the routes payload now.
  //
  // Null until the routes land, which the filter reads as "don't filter yet" rather than "nothing has a
  // shape" — the difference between a complete list a moment early and an empty panel.
  const routeIdsWithShapes = React.useMemo(() => {
    if (!routeMap) return null;
    const ids = new Set<string>();
    for (const route of routeMap.values())
      if (route.hasShape) ids.add(route.id);
    return ids;
  }, [routeMap]);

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

  // Group routes by feed key (route.feed if set, else route_type string), and
  // within each feed collapse duplicate route_ids into one RouteGroup (see
  // groupKey). `routes` is already sorted, so first-seen order is preserved.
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
      // The group's name comes from the member most partitions agree with, not whichever sorted first.
      group.route = pickRepresentative(
        group.memberIds.map((id) => routeMap?.get(id) ?? route),
        (member) => member.longName ?? "",
      );
    }
    return m;
    // routeMap as well as routes: groupKey unions over the WHOLE map (see app/lib/route-group.ts), so
    // the grouping is a function of both. `routes` is derived from routeMap, so this adds no renders.
  }, [routes, routeMap]);

  // route_id → its group key. A group is keyed by identity, not by one id (bus 742 is four route_ids),
  // so anything naming a single route_id — a shape's meta, an information-panel badge asking for the
  // route to be revealed — has to come through here to find the row it belongs to.
  const routeToGroup = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const groups of groupsByFeed.values())
      for (const group of groups)
        for (const id of group.memberIds) m.set(id, group.key);
    return m;
  }, [groupsByFeed]);

  // The group the panel currently has open. Matched through routeToGroup rather than against
  // group.route.route_id directly, so a request to open a route by ITS OWN id lands on the right row
  // even when that id isn't the one the group elected to display (see pickRepresentative).
  const openGroupKey = openRoute ? (routeToGroup.get(openRoute) ?? null) : null;

  // The app clock, ticked each minute, so every status dot's "upcoming / running now" advances as time
  // passes (and rolls over midnight) without a reload. One value drives every row.
  const now = useNow(30_000);
  const toggleNetwork = (id: string) =>
    update((s) => {
      const next = new Set(s.networkModes);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return { networkModes: next };
    });
  // Show/hide a whole mode by toggling every child route's hidden state — the mode
  // checkbox is a true parent of its route checkboxes (all/some/none), so there's
  // one source of truth (hiddenIds) and no separate enabled/hidden split to drift.
  const setRoutesShown = (routeIds: string[], shown: boolean) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (shown) routeIds.forEach((id) => next.delete(id));
      else routeIds.forEach((id) => next.add(id));
      return next;
    });

  // Rows for whichever ROUTES have had their shapes fetched. A route's variants are built from its own
  // shapes — a handful — rather than from a whole-network metadata payload, which is what this used to
  // scan on the main thread for eleven modes nobody had opened.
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

  // Which groups have had their shapes fetched — so a row can tell "no variants" from "not asked yet".
  const loadedGroups = React.useMemo(() => {
    const keys = new Set<string>();
    for (const detail of shapeDetails.values()) {
      const key = routeToGroup.get(detail.routeId);
      if (key) keys.add(key);
    }
    return keys;
  }, [shapeDetails, routeToGroup]);

  // Fetch a route's shapes when its row is opened — the whole of what the list needs about it.
  //
  // And name those routes to the sync poll in the same breath. The variants about to appear are drawn
  // per SHAPE, which the poll only covers for the modes being shown; naming them here is what gets a
  // dot onto a variant of a mode that is switched off. It rides the next sync response rather than a
  // request of its own — see setOpenRoutes.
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

  // Every group's variants, unfiltered. (This was the "Active today" filter's hook — it pruned variants
  // to those running today; the toggle is gone, so the list is always the full set.)
  const displayVariantsByGroup = variantsByGroup;

  // The panel's own surface: the floating card on desktop AND tablet, or nothing on mobile, where the
  // BottomSheet supplies it. Shared by the loading and loaded returns so the two can't drift apart.
  //
  // The card sizes to its CONTENT at both widths — no h-full — and PANEL_MAX_HEIGHT caps it at the
  // viewport, at which point the list below scrolls. Tablet used to stretch to the pinned slot, which read
  // as a bug rather than a layout: with a mode collapsed the card was 876px of mostly empty glass on a
  // 900px viewport, against 612px of exactly-the-headers on desktop. Only a SELECTION fills the tablet
  // slot, because its stacked sections split a known height between them (see useResizableSecondary).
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

  // Still loading. Show the SURFACE and the header rather than nothing.
  //
  // This used to `return null`, and that read very differently by layout: desktop's card IS this
  // component's own Panel, so returning null erased the panel entirely and the app came up as a bare map.
  // Tablet and mobile kept theirs, because their surface is the BottomSheet that ResponsiveLayout renders
  // whatever goes inside it — so the small layouts showed a panel while loading and the large one didn't.
  //
  // FilterHeader can render straight away: it reads the settings, zoom and selection contexts and none of
  // the route data. onCollapseAll is a no-op here — there are no expanded rows to collapse yet.
  //
  // Held until the SHAPED ROUTE IDS are in as well, not just the routes. Every mode row's checkbox is
  // all/some/none over the routes that can be toggled, and a route that can be toggled is one with a
  // shape — so without that list each row renders with nothing to toggle and therefore an unticked box,
  // over a map that is already drawing those very modes. A header with nothing under it says "still
  // loading"; an unticked Tram says something false.
  //
  // This used to wait on the whole network's shape METADATA, 4.66 MB, because the rows were built from
  // it here. They are built server-side now and the list is 3 KB, so the panel comes up with the first
  // payload instead of after the deferred one.
  if (!map || routes.length === 0)
    return shell(<FilterHeader drillIn={drillIn} onCollapseAll={() => {}} />);

  // Toggle a whole group at once: if every member is currently shown, hide them
  // all; otherwise show them all (so a partially-hidden group snaps back to on).
  const toggleGroup = (memberIds: string[]) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      const allShown = memberIds.every((id) => !next.has(id));
      if (allShown) memberIds.forEach((id) => next.add(id));
      else memberIds.forEach((id) => next.delete(id));
      return next;
    });

  // Open a route's variants — single-open. Drilling (mobile, or any panel too short to expand inline)
  // always opens its page; otherwise toggle the inline expansion (re-tapping the open route closes it).
  // Takes the GROUP, not an id: openRoute may hold a member id an information-panel badge asked for
  // rather than the id this row displays, and re-tapping the open row has to close it either way.
  const toggleExpanded = (group: RouteGroup) =>
    onOpenRoute(drillIn || openGroupKey !== group.key ? group.route.id : null);

  const selectVariant = (variant: Variant) => {
    if (!map || !shapesMap) return;
    const { shape_id } = variant.trip;
    if (!shape_id) return;
    // The row was built from this variant, so its group is already known — no need for the lazy
    // fetch to re-derive it from the route (see Selected.variantShapeIds).
    setSelected({ trip: variant.trip, variantShapeIds: variant.shapeIds });
    const shapes = shapesMap.get(shape_id);
    if (shapes) {
      const bounds = shapeBounds(shapes);
      // Defer one frame: setSelected swaps the sheet to the (shorter) details view, which republishes its
      // mid height. Fitting synchronously here would clear the taller filters height instead, floating the
      // shape above the panel. See getFitPadding / BottomSheet.measure.
      if (bounds)
        requestAnimationFrame(() =>
          map.fitBounds(bounds, { padding: getFitPadding() }),
        );
    }
    // If the shape isn't loaded, the on-demand effect in maps.tsx fetches it and
    // calls fitBounds once it arrives.
  };

  // "Collapse all" closes the open mode + route accordions only — it must NOT touch route visibility
  // (hiddenIds), or it would re-check every route/variant the user had filtered out.
  const collapseAll = () => {
    onOpenRoute(null);
    onOpenMode(null);
  };

  // Same rich rows for every mode: route icon, variants, group toggle, click.
  //
  // A BOOLEAN, not the alerts themselves. The row only ever rendered a badge from
  // countActiveDisruptions(...) > 0, so the text it used to be handed — the whole network's worth, on
  // everyone's poll — was never read here. /api/sync states which route ids have an active one and the
  // words are fetched when a panel opens (see useSelectionDisruptions).
  const groupDisrupted = (group: RouteGroup): boolean =>
    group.memberIds.some((id) => disruptedRoutes.has(id));

  // One row per RouteGroup — its checkbox drives every collapsed member route_id.
  // Rows render whether or not the route has variants.
  const renderRow = (group: RouteGroup) => (
    <RouteRow
      checked={group.memberIds.every((id) => !hiddenIds.has(id))}
      disrupted={groupDisrupted(group)}
      // Mobile drills into the route-variants page (never inline); desktop/tablet expand inline, single-open.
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
      // The dot for this group, straight from the server — the strongest of what it decided for each
      // member route. Nothing is combined here any more: the evidence and the timetable are both
      // resolved server-side (see SyncSections.routes), which is what the row shows until the group's
      // shapes arrive and the per-variant dots take over.
      syncStatus={bestStatus(
        group.memberIds.map((id) => routeStatus.get(id) ?? null),
      )}
      trackerShapeIds={trackerShapeIds}
      unplacedShapeIds={unplacedShapeIds}
      variants={displayVariantsByGroup.get(group.key) ?? []}
    />
  );

  // One list per mode. Replacement buses used to be pulled into a section of their own at the foot of
  // the train list, because they sorted in among the real lines by icon code; they are their own mode
  // now (see MODES), so the grouping does that work.
  const routeRows = (groups: RouteGroup[]) => (
    // px-2 is the content inset (row content and the section headings line up with it); the inner <ul>
    // bleeds back out by the same amount (-mx-2) so each row's rounded hover fill overflows toward the
    // panel edge — the information-panel look.
    <div className="flex min-h-0 flex-1 flex-col gap-2 px-2 py-1">
      <ul className="-mx-2">{groups.map(renderRow)}</ul>
    </div>
  );

  // Mobile drill-in: the open mode rendered as a full page, if there is one.
  const drilled =
    drillIn && openMode
      ? (MODES.find((m) => m.feed === openMode) ?? null)
      : null;
  // A level deeper: a drilled route within the drilled mode → its variants page.
  const drilledGroup =
    drilled && openGroupKey
      ? ((groupsByFeed.get(drilled.feed) ?? []).find(
          (g) => g.key === openGroupKey,
        ) ?? null)
      : null;

  const body = drilledGroup ? (
    <>
      {/* Route-variants drill page (mobile): route icon + name, back to the mode page, its variants below. */}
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
          variants={displayVariantsByGroup.get(drilledGroup.key) ?? []}
        />
      </div>
    </>
  ) : drilled ? (
    <>
      {/* Mode page (mobile): the mode pictogram + name — mirroring the route-variant header (icon then
          headsign) — with the mode's routes filling the body below. Back sits on the right, matching the
          details panel's back/close. */}
      <Summary className="items-center">
        {drilled.image && (
          // CSS-masked local SVG pictogram tinted via backgroundColor; next/image can't mask it and
          // offers no benefit here.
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
      {/* Mobile: the search lives in the sheet, under the header. It's above the peek marker so it stays
          visible at the smallest snap; focusing it raises the sheet to full and its results fill it. */}
      {drillIn && searchSlotRef && (
        <div className="flex min-h-0 w-full flex-col" ref={searchSlotRef} />
      )}
      {/* Sheet peek boundary: the header (+ mobile search) is the "summary" shown at the smallest snap. */}
      {bare && <div aria-hidden data-snap="peek" />}
      {/* px-2: breathing-room inset for the scroll region; mode headers bleed back
          out (-mx-2) to full-bleed dividers, row fills overflow to this edge.
          data-snap-list: the sheet reads this region's scrollHeight for its "full" snap. Hidden while the
          in-sheet search is open so its results own the space.
          THE single scroll region: an expanded mode renders all its routes in flow here (see Mode), so
          this scrolls the open mode's rows and the other modes' headers together. It used to be two
          nested scrollers, with the open mode claiming the leftover height — which left it nothing to
          claim, and no rows visible at all, once ten collapsed headers no longer fitted. */}
      {!searchOpen && (
        <div
          className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2"
          data-snap-list
          style={bare ? { paddingBottom: "8px" } : undefined}
        >
          {MODES.map((mode) => {
            const modeGroups = groupsByFeed.get(mode.feed) ?? [];
            // Parent reflects only the routes that actually have a checkbox: variant-less
            // routes (e.g. replacement buses) draw nothing and can't be toggled, so
            // counting them would peg the parent at indeterminate forever. Derive all/some
            // from each group's own checked state (every member shown) — the exact value
            // its child checkbox displays — so parent and children can never disagree.
            //
            // Asked of the SHAPED ROUTE IDS rather than of the loaded variants: a group has variants
            // exactly when one of its routes has a shape, and that answer covers the whole network for
            // 3 KB. Reading it off the variants instead would mean every mode whose rows have not been
            // fetched showed an unticked box over a map that is drawing it — the modes are loaded one
            // at a time now, so that window is most of them, most of the time.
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
            // Disable when the current filter leaves no routes rendered to act on — but keep the checkbox's
            // state (above) unchanged so disabling doesn't visually uncheck it. Derived from the same
            // shaped-route answer as above, so a mode whose rows are not loaded yet is not mistaken for
            // a mode with nothing in it.
            const noneShownNow = toggleableGroups.length === 0;
            return (
              <Mode
                checked={allShown}
                count={modeGroups.length}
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
                // Mobile: the row drills into the mode page. Wider layouts open it inline as a single-open
                // accordion (only openMode expanded; tapping the open one again closes it). In drill-in mode
                // expanded=false leaves the chevron pointing right ("go to page").
                toggleDisabled={noneShownNow}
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
