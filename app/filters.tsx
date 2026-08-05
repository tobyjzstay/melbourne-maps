import { Feed } from "@/types/feed";
import { Direction, Route, RouteType, Shape, Stop, Trip } from "@/types/gtfs";
import {
  Bug,
  CalendarArrowUp,
  Car,
  ChevronRight,
  IdCard,
  ListCollapse,
  Moon,
  Route as RouteIcon,
  Shapes,
  Tag,
  TrainTrack,
} from "lucide-react";
import React from "react";
import { Panel } from "./components/Panel";
import { StatusDot } from "./components/StatusDot";
import { useIsOverflowing } from "./components/util";
import { FIT_PADDING } from "./constants";
import { MODES } from "./lib/modes";
import { RAIL_CATEGORIES, RailCategory } from "./lib/rail";
import { shapeFingerprint, VariantKind, variantSuffix } from "./lib/variants";
import { MapContext, SelectedContext } from "./maps";
import { getRouteCode, Icon } from "./route-icon";
import { shapeBounds, ShapeMeta } from "./util";

const NO_NETWORK_FEEDS: Set<Feed> = new Set([
  Feed.Bus,
  Feed.RegionalBus,
  Feed.Coach,
  Feed.Interstate,
  Feed.SkyBus,
  Feed.SRL,
  Feed.MAR,
]);

type RouteVariant = {
  direction: Direction;
  trip: Trip;
  tripCount: number; // how many trips run this geometry — the standard route runs the most
  shapeIds: Shape["shape_id"][]; // all shape_ids sharing this geometry (PTV re-issues per service period)
};

// Melbourne reissues one real bus route under several dataset partitions, so the
// same service appears as multiple route_ids sharing both route_short_name and
// route_long_name (e.g. "200 Bulleen - City" under route_id prefixes 14/17/33).
// Collapse those into a single row. long_name is part of the key because regional
// towns reuse bare numbers ("5" is a different route in Bendigo, Torquay, Moe, …),
// so keying on the number alone would wrongly merge unrelated services.
type RouteGroup = {
  key: string;
  route: Route; // representative — every member shares name/colour/type
  memberIds: Route["route_id"][]; // every route_id collapsed into this row
};

// PTV lists rail-replacement buses as their own routes within the train feed,
// tagged with this short name (route_ids end in "-R"). Most carry no shapes (so no
// variants), but they're still real routes — surface them in a separate section
// rather than mixed among the real lines.
const isReplacementBus = (route: Route): boolean => route.route_short_name === "Replacement Bus";

function groupKey(route: Route): string {
  const feed = route.feed ?? String(route.route_type);
  return [feed, route.route_short_name ?? "", route.route_long_name ?? ""].join("\x1f");
}

// A shape's endpoint stop names, cached by geometry reference. nearestStopName
// scans every stop, so without this the ~2000 loaded variants would each trigger
// two full stop scans on every variantsByGroup recompute (e.g. each selection,
// which grows shapesMap) — the main cause of the on-click freeze.
const endpointNamesCache = new WeakMap<Shape[], { start: string; end: string }>();
function shapeEndpointNames(coords: Shape[], stopMap: Map<string, Stop>): { start: string; end: string } {
  let ep = endpointNamesCache.get(coords);
  if (!ep) {
    // coords are already ordered by shape_pt_sequence (decodeCompactShapes).
    const s = coords[0];
    const e = coords[coords.length - 1];
    ep = {
      start: nearestStopName(s.shape_pt_lat, s.shape_pt_lon, stopMap),
      end: nearestStopName(e.shape_pt_lat, e.shape_pt_lon, stopMap),
    };
    endpointNamesCache.set(coords, ep);
  }
  return ep;
}

function nearestStopName(lat: number, lon: number, stopMap: Map<string, Stop>): string {
  let best = Infinity;
  let name = "";
  for (const stop of stopMap.values()) {
    if (stop.stop_lat == null || stop.stop_lon == null) continue;
    const d = (stop.stop_lat - lat) ** 2 + (stop.stop_lon - lon) ** 2;
    if (d < best) {
      best = d;
      name = stop.stop_name ?? stop.stop_id;
    }
  }
  return name;
}

function buildVariants(
  routeId: string,
  routeTrips: Trip[],
  shapesMap: Map<string, Shape[]>,
  shapeMetaMap: Map<string, ShapeMeta>,
  stopMap: Map<string, Stop> | null,
): RouteVariant[] {
  // Group trips by stop-pattern id (from ingest). Every shape sharing an ordered
  // stop sequence collapses to one variant — this catches the many service-period
  // shape_ids PTV reissues for one pattern — while each genuinely distinct stopping
  // pattern (express, short-working, …) stays a separate variant, so all of them
  // surface. When a pattern id is missing (-1), fall back to geometry fingerprint
  // (loaded shapes) or headsign+direction (unloaded), matching the old behaviour.
  const groups = new Map<string, { trip: Trip; shapeIds: string[]; tripCount: number; hasMain: boolean }>();
  const fpCache = new Map<string, string>();

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const meta = shapeMetaMap.get(trip.shape_id);
    let key: string;
    if (meta && meta.pattern >= 0) {
      key = `p:${meta.pattern}`;
    } else {
      const coords = shapesMap.get(trip.shape_id);
      if (coords) {
        let fp = fpCache.get(trip.shape_id);
        if (fp === undefined) fpCache.set(trip.shape_id, (fp = shapeFingerprint(coords)));
        key = `f:${fp}`;
      } else {
        key = `u:${trip.direction_id ?? 0}:${trip.trip_headsign ?? ""}`;
      }
    }
    const isMain = meta?.kind === "main";
    const group = groups.get(key);
    if (!group) {
      groups.set(key, { trip, shapeIds: [trip.shape_id], tripCount: 1, hasMain: isMain });
    } else {
      group.shapeIds.push(trip.shape_id);
      group.tripCount++;
      // Prefer the main shape as the group's representative: its geometry is loaded,
      // so the label can show endpoints and selecting needs no fetch.
      if (isMain && !group.hasMain) {
        group.trip = trip;
        group.hasMain = true;
      }
    }
  }

  const variants: RouteVariant[] = [];
  for (const [, { trip, shapeIds, tripCount }] of groups) {
    variants.push({
      direction: trip.direction_id ?? Direction.Outbound,
      trip,
      tripCount,
      shapeIds,
    });
  }

  variants.sort((a, b) => {
    const { trip_headsign: aHeadsign = "" } = a.trip;
    const { trip_headsign: bHeadsign = "" } = b.trip;
    const aTrips = shapeMetaMap.get(a.trip.shape_id ?? "")?.trips ?? a.tripCount;
    const bTrips = shapeMetaMap.get(b.trip.shape_id ?? "")?.trips ?? b.tripCount;
    return (
      a.direction - b.direction || aHeadsign.localeCompare(bHeadsign, undefined, { numeric: true }) || bTrips - aTrips
    );
  });
  return variants;
}

// A variant sub-route button. Its own component so each gets its own
// overflow ref (hooks can't run in a loop) and hover-triggered marquee label.
function VariantButton({
  route,
  variant,
  suffix,
  liveShapeIds,
  onSelect,
}: {
  route: Route;
  variant: RouteVariant;
  suffix: string;
  liveShapeIds: Set<string>;
  onSelect: () => void;
}) {
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();

  const { trip } = variant;
  const { trip_headsign } = trip;
  const { route_type } = route;

  const name = getName(route_type, trip_headsign);

  return (
    <button
      type="button"
      onClick={onSelect}
      className="group flex w-full items-center gap-1 px-2 py-1 text-left text-xs text-zinc-300 hover:bg-white/5"
    >
      <Icon route={route} size="sm" suffix={suffix} />
      <span
        ref={ref}
        className="relative flex-1 w-0 overflow-hidden whitespace-nowrap text-ellipsis group-hover:text-clip"
      >
        <span className={`marquee${overflowing ? " animate" : ""}`}>{name}</span>
      </span>
      <StatusDot shapeIds={variant.shapeIds} liveShapeIds={liveShapeIds} />
    </button>
  );
}

type RouteRowProps = {
  route: Route;
  checked: boolean;
  expanded: boolean;
  variants: RouteVariant[];
  liveShapeIds: Set<string>;
  variantKinds: Map<string, VariantKind>;
  onToggle: () => void;
  onToggleExpanded: () => void;
  onSelectVariant: (variant: RouteVariant) => void;
};

function RouteRow({
  route,
  checked,
  expanded,
  variants,
  liveShapeIds,
  variantKinds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  // Must be called here (not in a parent loop) so each row gets its own ref/state.
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();

  const { route_short_name, route_long_name } = route;

  const name = getName(route.route_type, route_long_name ?? route_short_name);

  const iconText = (v: RouteVariant) => {
    const routeCode = getRouteCode(route);
    const suffix = variantSuffix(v.trip.shape_id ? variantKinds.get(v.trip.shape_id) : undefined, route.route_type);
    return routeCode + suffix;
  };

  const byIcon = (a: RouteVariant, b: RouteVariant) => {
    const { trip_headsign: aHeadsign = "" } = a.trip;
    const { trip_headsign: bHeadsign = "" } = b.trip;
    const aText = iconText(a);
    const bText = iconText(b);
    return (
      compareIconText(aText, bText) ||
      aHeadsign.localeCompare(bHeadsign, undefined, { numeric: true }) ||
      b.tripCount - a.tripCount
    );
  };

  const outbound = variants.filter((v) => v.direction === Direction.Outbound).sort(byIcon);
  const inbound = variants.filter((v) => v.direction === Direction.Inbound).sort(byIcon);
  const allShapeIds = variants.flatMap((v) => v.shapeIds);

  return (
    <li>
      <div className="flex items-center gap-2 px-3 py-1 hover:bg-white/5" style={{ opacity: checked ? 1 : 0.45 }}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => {
            e.stopPropagation();
            onToggle();
          }}
          className="h-4 w-4 shrink-0 accent-emerald-500"
          onClick={(e) => e.stopPropagation()}
        />
        {/* group here so hovering anywhere on the button triggers the marquee */}
        <button
          type="button"
          onClick={onToggleExpanded}
          className="group flex flex-1 cursor-pointer items-center gap-1 text-left"
        >
          <Icon route={route} showNightRoute />
          <span
            ref={ref}
            className="relative flex-1 w-0 overflow-hidden whitespace-nowrap text-ellipsis group-hover:text-clip text-xs text-zinc-300"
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
              <div key={label} className="pl-8">
                <p className="px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-500">{label}</p>
                {items.map((variant, i) => (
                  <VariantButton
                    key={variant.trip.shape_id ?? i}
                    route={route}
                    variant={variant}
                    suffix={variantSuffix(
                      variant.trip.shape_id ? variantKinds.get(variant.trip.shape_id) : undefined,
                      route.route_type,
                    )}
                    liveShapeIds={liveShapeIds}
                    onSelect={() => onSelectVariant(variant)}
                  />
                ))}
              </div>
            ),
          )}
        </div>
      )}
    </li>
  );
}

function ModeSection({
  name,
  count,
  checked,
  indeterminate,
  onToggleAll,
  networkActive,
  onToggleNetwork,
  trackActive,
  onToggleTrack,
  expanded,
  onToggle,
  children,
}: {
  name: string;
  count: number;
  checked: boolean;
  indeterminate: boolean;
  onToggleAll: () => void;
  networkActive?: boolean;
  onToggleNetwork?: () => void;
  trackActive?: boolean;
  onToggleTrack?: () => void;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const checkboxRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const mode = MODES.find((m) => m.label === name);

  const { color, image } = mode ?? {};

  return (
    <>
      {/* Only one mode is open at a time (accordion), so its long list is the only
          thing to scroll. While it's open, pin its header to the top (solid bg so
          rows pass cleanly behind it) as a one-click way to collapse back to the
          full mode menu. Collapsed headers scroll normally. */}
      <div
        className={`${expanded ? "sticky top-0 z-20 bg-zinc-900" : ""} flex w-full items-center gap-2 px-2 py-2`}
        onClick={onToggle}
      >
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={checked}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleAll()}
          aria-label={`Show or hide all ${name}`}
          className="h-4 w-4 shrink-0 accent-emerald-600"
        />
        <span className="flex flex-1 items-center gap-2 text-left">
          {image && (
            <img
              src={`/pictograms/${image}.svg`}
              alt=""
              className="vehicle-pictogram size-8 shrink-0"
              style={{
                backgroundColor: color,
              }}
            />
          )}
          <span className="text-sm font-semibold">{name}</span>
          <span className="text-xs tabular-nums opacity-80">{count}</span>
        </span>
        {onToggleTrack && (
          <button
            aria-label={`${trackActive ? "Hide" : "Show"} tracks`}
            aria-pressed={trackActive}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${trackActive ? "" : "opacity-50"}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTrack();
            }}
            title={`${trackActive ? "Hide" : "Show"} tracks`}
            type="button"
          >
            <TrainTrack className="size-4" />
          </button>
        )}
        {onToggleNetwork && (
          <button
            aria-label={`${networkActive ? "Hide" : "Show"} network`}
            aria-pressed={networkActive}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${networkActive ? "" : "opacity-50"}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleNetwork();
            }}
            title={`${networkActive ? "Hide" : "Show"} network`}
            type="button"
          >
            <RouteIcon className="size-4" />
          </button>
        )}
        <span aria-label={expanded ? "Collapse" : "Expand"} className="shrink-0">
          <ChevronRight className={`size-4 transition ${expanded ? "rotate-90" : ""}`} />
        </span>
      </div>
      {expanded && children}
    </>
  );
}

export function Filters() {
  const {
    map,
    routeMap,
    shapeMetaMap,
    shapesMap,
    stopMap,
    hiddenIds,
    setHiddenIds,
    liveShapeIds,
    variantKinds,
    networkModes,
    setNetworkModes,
    showTracks,
    setShowTracks,
    railNetwork,
    setRailNetwork,
    showVehicles,
    setShowVehicles,
    showVehicleId,
    setShowVehicleId,
    showVehicleLabel,
    setShowVehicleLabel,
    showVehicleType,
    setShowVehicleType,
    showVehicleUpdated,
    setShowVehicleUpdated,
    debugMode,
    setDebugMode,
    nightMode,
    setNightMode,
  } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  // Routes that have at least one classified shape — i.e. something to render and
  // expand. Some GTFS routes carry no shapes (empty/defunct routes): they'd show as
  // dead rows with no variants and draw nothing, so drop them from the panel.
  // Replacement buses are exempt — most have no shape_id, but they're real services
  // we want listed (in their own section).
  const routeIdsWithShapes = React.useMemo(() => {
    if (!shapeMetaMap) return null; // shapes not loaded yet — don't filter prematurely
    const ids = new Set<string>();
    for (const meta of shapeMetaMap.values()) ids.add(meta.route_id);
    return ids;
  }, [shapeMetaMap]);

  const routes = React.useMemo(() => {
    if (!routeMap) return [];
    const list = Array.from(routeMap.values()).filter(
      (r) => !routeIdsWithShapes || routeIdsWithShapes.has(r.route_id) || isReplacementBus(r),
    );
    return list.sort((a, b) => compareIconText(getRouteCode(a) ?? "", getRouteCode(b) ?? ""));
  }, [routeMap, routeIdsWithShapes]);

  // Group routes by feed key (route.feed if set, else route_type string), and
  // within each feed collapse duplicate route_ids into one RouteGroup (see
  // groupKey). `routes` is already sorted, so first-seen order is preserved.
  const groupsByFeed = React.useMemo(() => {
    const m = new Map<string, RouteGroup[]>();
    const byKey = new Map<string, RouteGroup>();
    for (const route of routes) {
      const feed = route.feed ?? String(route.route_type);
      const key = groupKey(route);
      let group = byKey.get(key);
      if (!group) {
        byKey.set(key, (group = { key, route, memberIds: [] }));
        let list = m.get(feed);
        if (!list) m.set(feed, (list = []));
        list.push(group);
      }
      group.memberIds.push(route.route_id);
    }
    return m;
  }, [routes]);

  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(new Set());
  // Which mode sections are open. First mode starts expanded.
  const [expandedModes, setExpandedModes] = React.useState<Set<string>>(() => new Set());
  // Accordion: opening a mode collapses any other, so there's never more than one
  // long list — makes "collapse the current one to get back to the menu" the whole
  // navigation model between modes.
  const toggleMode = (id: string) => setExpandedModes((prev) => (prev.has(id) ? new Set() : new Set([id])));
  const toggleNetwork = (id: string) =>
    setNetworkModes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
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

  const variantsByGroup = React.useMemo(() => {
    const m = new Map<string, RouteVariant[]>();
    if (!shapeMetaMap || !shapesMap) return m;
    // route_id → its group key, so each shape's trips land in the merged group.
    const routeToGroup = new Map<string, string>();
    for (const groups of groupsByFeed.values())
      for (const group of groups) for (const id of group.memberIds) routeToGroup.set(id, group.key);
    // One synthetic trip per shape_id (the representative trip stored in shape-meta),
    // bucketed by group so duplicate route_ids' variants merge. buildVariants then
    // re-collapses identical stop patterns/geometries shared across the duplicates.
    const tripsByGroup = new Map<string, Trip[]>();
    for (const [shapeId, meta] of shapeMetaMap) {
      const key = routeToGroup.get(meta.route_id);
      if (!key) continue;
      const trip: Trip = {
        trip_id: meta.trip_id,
        route_id: meta.route_id as Trip["route_id"],
        shape_id: shapeId,
        trip_headsign: meta.headsign,
        direction_id: meta.direction as Direction,
        service_id: "",
      };
      let list = tripsByGroup.get(key);
      if (!list) tripsByGroup.set(key, (list = []));
      list.push(trip);
    }
    for (const groups of groupsByFeed.values())
      for (const group of groups)
        m.set(group.key, buildVariants(group.key, tripsByGroup.get(group.key) ?? [], shapesMap, shapeMetaMap, stopMap));
    return m;
  }, [groupsByFeed, shapeMetaMap, shapesMap, stopMap]);

  if (!map || routes.length === 0) return null;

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

  const toggleExpanded = (routeId: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });

  const selectVariant = (variant: RouteVariant, _route: Route) => {
    if (!map || !shapesMap) return;
    const { shape_id } = variant.trip;
    if (!shape_id) return;
    setSelected({ trip: variant.trip });
    const shapes = shapesMap.get(shape_id);
    if (shapes) {
      const bounds = shapeBounds(shapes);
      if (bounds) map.fitBounds(bounds, { padding: FIT_PADDING });
    }
    // If the shape isn't loaded, the on-demand effect in maps.tsx fetches it and
    // calls fitBounds once it arrives.
  };

  // Same rich rows for every mode: route icon, variants, group toggle, click.
  // One row per RouteGroup — its checkbox drives every collapsed member route_id.
  // Rows render whether or not the route has variants.
  const renderRow = (group: RouteGroup) => (
    <RouteRow
      key={group.key}
      route={group.route}
      checked={group.memberIds.every((id) => !hiddenIds.has(id))}
      expanded={expandedIds.has(group.route.route_id)}
      variants={variantsByGroup.get(group.key) ?? []}
      liveShapeIds={liveShapeIds}
      variantKinds={variantKinds}
      onToggle={() => toggleGroup(group.memberIds)}
      onToggleExpanded={() => toggleExpanded(group.route.route_id)}
      onSelectVariant={(variant) => selectVariant(variant, group.route)}
    />
  );

  // Rail-replacement-bus routes sort in with the train lines by icon code; pull
  // them into their own section at the bottom rather than interleaved.
  const routeRows = (groups: RouteGroup[]) => {
    const lines = groups.filter((g) => !isReplacementBus(g.route));
    const buses = groups.filter((g) => isReplacementBus(g.route));
    return (
      <ul className="py-1">
        {lines.map(renderRow)}
        {buses.length > 0 && (
          <li>
            <p className="px-3 pt-2 pb-0.5 text-[10px] font-medium uppercase tracking-wide text-zinc-500">
              Replacement buses
            </p>
            <ul>{buses.map(renderRow)}</ul>
          </li>
        )}
      </ul>
    );
  };

  return (
    <Panel className="left-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col overflow-hidden">
      <div className="border-b border-white/10 px-4 py-3">
        <div className="flex items-center justify-between">
          <h1 className="text-sm font-semibold">Melbourne Maps</h1>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => setShowVehicles((v) => !v)}
              aria-pressed={showVehicles}
              title={`${showVehicles ? "Hide" : "Show"} vehicles`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicles ? "" : "opacity-50"}`}
            >
              <Car className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowVehicleLabel(false);
                setShowVehicleId((v) => !v);
              }}
              aria-pressed={showVehicleId}
              title={`${showVehicleId ? "Hide" : "Show"} IDs`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleId ? "" : "opacity-50"}`}
            >
              <IdCard className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setShowVehicleId(false);
                setShowVehicleLabel((v) => !v);
              }}
              aria-pressed={showVehicleLabel}
              title={`${showVehicleLabel ? "Hide" : "Show"} classes`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleLabel ? "" : "opacity-50"}`}
            >
              <Shapes className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowVehicleType((v) => !v)}
              aria-pressed={showVehicleType}
              title={`${showVehicleType ? "Hide" : "Show"} types`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleType ? "" : "opacity-50"}`}
            >
              <Tag className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowVehicleUpdated((v) => !v)}
              aria-pressed={showVehicleUpdated}
              title={`${showVehicleUpdated ? "Hide" : "Show"} last updated`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${showVehicleUpdated ? "" : "opacity-50"}`}
            >
              <CalendarArrowUp className="size-4" />
            </button>
            <button
              type="button"
              onClick={() => setNightMode((v) => !v)}
              aria-pressed={nightMode}
              title={`${nightMode ? "Hide" : "Show"} Night Network`}
              className={`shrink-0 rounded p-1 transition hover:bg-hover ${nightMode ? "" : "opacity-50"}`}
            >
              <Moon className="size-4" />
            </button>
            {/* Debug mode is a development-only affordance. */}
            {process.env.NODE_ENV === "development" && (
              <button
                type="button"
                onClick={() => setDebugMode((v) => !v)}
                aria-pressed={debugMode}
                title={`${debugMode ? "Disable" : "Enable"} debug mode`}
                className={`shrink-0 rounded p-1 transition hover:bg-hover ${debugMode ? "" : "opacity-50"}`}
              >
                <Bug className="size-4" />
              </button>
            )}
          </div>
        </div>
        <div className="flex align-center justify-between gap-2 mt-2">
          <label className="flex items-center gap-2 text-xs">
            <TrainTrack className={`shrink-0 rounded p-1 transition ${railNetwork ? "" : "opacity-50"}`} />
            <select
              value={railNetwork ?? ""}
              onChange={(e) => setRailNetwork((e.target.value || null) as RailCategory | null)}
              className="rounded bg-white/10 px-1.5 py-1 text-xs outline-none"
            >
              <option value="">Off</option>
              {RAIL_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => {
              setExpandedIds(new Set());
              setExpandedModes(new Set());
              setHiddenIds(new Set());
            }}
            title="Collapse all"
            className={`shrink-0 rounded p-1 transition hover:bg-hover`}
          >
            <ListCollapse className="size-4" />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">
        {MODES.map((mode) => {
          const modeGroups = groupsByFeed.get(mode.feed) ?? [];
          const modeRouteIds = modeGroups.flatMap((g) => g.memberIds);
          // Parent checkbox reflects its children: all shown → checked, some →
          // indeterminate, none → unchecked. Toggling it shows all (unless already
          // fully shown, then hides all).
          const allShown = modeRouteIds.length > 0 && modeRouteIds.every((id) => !hiddenIds.has(id));
          const someShown = modeRouteIds.some((id) => !hiddenIds.has(id));
          return (
            <ModeSection
              key={mode.feed}
              name={mode.label}
              count={modeGroups.length}
              checked={allShown}
              indeterminate={someShown && !allShown}
              onToggleAll={() => setRoutesShown(modeRouteIds, !allShown)}
              networkActive={networkModes.has(mode.feed)}
              onToggleNetwork={NO_NETWORK_FEEDS.has(mode.feed) ? undefined : () => toggleNetwork(mode.feed)}
              trackActive={mode.feed === String(RouteType.Tram) ? showTracks : undefined}
              onToggleTrack={mode.feed === String(RouteType.Tram) ? () => setShowTracks((v) => !v) : undefined}
              expanded={expandedModes.has(mode.feed)}
              onToggle={() => toggleMode(mode.feed)}
            >
              {modeGroups.length > 0 ? (
                routeRows(modeGroups)
              ) : (
                <p className="px-4 py-2 text-xs text-zinc-500">Loading…</p>
              )}
            </ModeSection>
          );
        })}
      </div>
    </Panel>
  );
}

function compareIconText(a: string, b: string): number {
  const am = a.match(/^(\d+)(.*)/);
  const bm = b.match(/^(\d+)(.*)/);
  if (am && bm) return parseInt(am[1], 10) - parseInt(bm[1], 10) || am[2].localeCompare(bm[2]);
  if (am) return -1;
  if (bm) return 1;
  return a.localeCompare(b);
}

export function getName(route_type: RouteType, name: string | undefined): string {
  switch (route_type) {
    case RouteType.Tram:
      name = name?.replace(/ - Stop D?\d+[A-Z]?$/, "");
      break;
    default:
      break;
  }
  return name ?? "N/A";
}
