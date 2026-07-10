import { Direction } from "@/types/common";
import { Route } from "@/types/routes";
import { Shape } from "@/types/shapes";
import { Stop } from "@/types/stops";
import { Trip } from "@/types/trips";
import { ChevronDown, ChevronRight, Route as RouteIcon, RouteOff } from "lucide-react";
import React from "react";
import { Panel } from "./components/Panel";
import { useIsOverflowing } from "./components/util";
import { COLORS, STROKE } from "./constants";
import { Icon } from "./icon";
import { compareRouteNumber } from "./lib/routes";
import { shapeFingerprint, VariantKind, variantSuffix } from "./lib/variants";
import { MapContext, TRAM_FEED } from "./maps";
import { getRouteColors, getZIndex, ZIndexLayer } from "./util";

type RouteVariant = {
  direction: Direction;
  headsign: string;
  label: string;
  trip: Trip;
  tripCount: number; // how many trips run this geometry — the standard route runs the most
  shapeIds: string[]; // all shape_ids sharing this geometry (PTV re-issues per service period)
};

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
  stopMap: Map<string, Stop> | null,
): RouteVariant[] {
  // Group trips by geometry fingerprint; collect all shape_ids per group.
  const byFp = new Map<string, { trip: Trip; shapeIds: string[]; tripCount: number }>();
  const fpCache = new Map<string, string>(); // fingerprint per shape_id (buses reuse shapes heavily)

  for (const trip of routeTrips) {
    if (!trip.shape_id) continue;
    const coords = shapesMap.get(trip.shape_id);
    if (!coords) continue;
    let fp = fpCache.get(trip.shape_id);
    if (fp === undefined) {
      fp = shapeFingerprint(coords);
      fpCache.set(trip.shape_id, fp);
    }
    const group = byFp.get(fp);
    if (!group) {
      byFp.set(fp, { trip, shapeIds: [trip.shape_id!], tripCount: 1 });
    } else {
      group.shapeIds.push(trip.shape_id!);
      group.tripCount++;
    }
  }

  const variants: RouteVariant[] = [];
  for (const [, { trip, shapeIds, tripCount }] of byFp) {
    const coords = shapesMap.get(trip.shape_id!)!;
    const sorted = coords.slice().sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
    const headsign = trip.trip_headsign ?? trip.shape_id ?? routeId;
    let label = headsign;
    if (stopMap && sorted.length > 0) {
      const s = sorted[0];
      const e = sorted[sorted.length - 1];
      const startStop = nearestStopName(s.shape_pt_lat, s.shape_pt_lon, stopMap);
      const endStop = nearestStopName(e.shape_pt_lat, e.shape_pt_lon, stopMap);
      if (startStop && endStop) label = `${headsign} (${startStop} → ${endStop})`;
    }
    variants.push({
      direction: trip.direction_id ?? Direction.OUTBOUND,
      headsign,
      label,
      trip,
      tripCount,
      shapeIds,
    });
  }

  variants.sort((a, b) => a.direction - b.direction || a.label.localeCompare(b.label));
  return variants;
}

function StatusDot({
  shapeIds,
  activeShapeIds,
  liveShapeIds,
}: {
  shapeIds: string[];
  activeShapeIds: Set<string> | null;
  liveShapeIds: Set<string>;
}) {
  if (activeShapeIds === null) return null; // schedule not loaded yet
  const scheduled = shapeIds.some((id) => activeShapeIds.has(id));
  const live = shapeIds.some((id) => liveShapeIds.has(id));
  if (scheduled || live) {
    return (
      <span
        title={scheduled ? "Running today" : "Live vehicle active"}
        className={`shrink-0 h-1.5 w-1.5 rounded-full ${scheduled ? "bg-emerald-400" : "bg-amber-400"}`}
      />
    );
  }
  return <span className="shrink-0 h-1.5 w-1.5 rounded-full bg-zinc-600" title="Not scheduled today" />;
}

// A variant sub-route button. Its own component so each gets its own
// overflow ref (hooks can't run in a loop) and hover-triggered marquee label.
function VariantButton({
  route,
  variant,
  suffix,
  activeShapeIds,
  liveShapeIds,
  onSelect,
}: {
  route: Route;
  variant: RouteVariant;
  suffix: string;
  activeShapeIds: Set<string> | null;
  liveShapeIds: Set<string>;
  onSelect: () => void;
}) {
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();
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
        <span className={`marquee${overflowing ? " animate" : ""}`}>{variant.label}</span>
      </span>
      <StatusDot shapeIds={variant.shapeIds} activeShapeIds={activeShapeIds} liveShapeIds={liveShapeIds} />
    </button>
  );
}

type RouteRowProps = {
  route: Route;
  checked: boolean;
  expanded: boolean;
  variants: RouteVariant[];
  activeShapeIds: Set<string> | null;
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
  activeShapeIds,
  liveShapeIds,
  variantKinds,
  onToggle,
  onToggleExpanded,
  onSelectVariant,
}: RouteRowProps) {
  // Must be called here (not in a parent loop) so each row gets its own ref/state.
  const { ref, overflowing } = useIsOverflowing<HTMLSpanElement>();

  // Order variants by the icon text (route number + d/a suffix), then by the
  // long name when those match.
  const iconText = (v: RouteVariant) =>
    `${route.route_short_name ?? ""}${variantSuffix(v.trip.shape_id ? variantKinds.get(v.trip.shape_id) : undefined)}`;
  // Within a suffix tier, the most-served geometry (the standard full route)
  // sorts first, so a short-working tail never leads its direction.
  const byIcon = (a: RouteVariant, b: RouteVariant) =>
    iconText(a).localeCompare(iconText(b), undefined, { numeric: true }) ||
    b.tripCount - a.tripCount ||
    a.label.localeCompare(b.label);

  const outbound = variants.filter((v) => v.direction === Direction.OUTBOUND).sort(byIcon);
  const inbound = variants.filter((v) => v.direction === Direction.INBOUND).sort(byIcon);
  const allShapeIds = variants.flatMap((v) => v.shapeIds);

  return (
    <li>
      <div className="flex items-center gap-2 px-2 py-1.5 hover:bg-white/5" style={{ opacity: checked ? 1 : 0.45 }}>
        <input
          type="checkbox"
          checked={checked}
          onChange={onToggle}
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
            <span className={`marquee${overflowing ? " animate" : ""}`}>{route.route_long_name}</span>
          </span>
          <div className="flex items-center gap-1">
            {variants.length > 0 &&
              (expanded ? (
                <ChevronDown className="size-3 shrink-0 text-zinc-500" />
              ) : (
                <ChevronRight className="size-3 shrink-0 text-zinc-500" />
              ))}
            <StatusDot shapeIds={allShapeIds} activeShapeIds={activeShapeIds} liveShapeIds={liveShapeIds} />
          </div>
        </button>
      </div>
      {expanded && (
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
                    key={i}
                    route={route}
                    variant={variant}
                    suffix={variantSuffix(variant.trip.shape_id ? variantKinds.get(variant.trip.shape_id) : undefined)}
                    activeShapeIds={activeShapeIds}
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

// Black/white text for legibility on a solid mode colour (relative luminance).
function readableTextColor(hex: string): string {
  const c = hex.replace("#", "");
  const r = parseInt(c.slice(0, 2), 16) / 255;
  const g = parseInt(c.slice(2, 4), 16) / 255;
  const b = parseInt(c.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? "#000000" : "#ffffff";
}

// A collapsible section for one transport mode (Trams today; Train/Bus later).
// The header is filled with the mode's network colour and carries a checkbox
// that shows/hides every route in the mode (indeterminate = only some shown).
function ModeSection({
  name,
  color,
  count,
  checked,
  indeterminate,
  onToggleAll,
  networkActive,
  onToggleNetwork,
  expanded,
  onToggle,
  children,
}: {
  name: string;
  color: string;
  count: number;
  checked: boolean;
  indeterminate: boolean;
  onToggleAll: () => void;
  networkActive?: boolean;
  onToggleNetwork?: () => void;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const checkboxRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <div>
      <div
        className="flex w-full items-center gap-2 px-4 py-2.5"
        style={{ backgroundColor: color, color: readableTextColor(color) }}
      >
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={checked}
          onChange={onToggleAll}
          aria-label={`Show or hide all ${name}`}
          className="h-4 w-4 shrink-0 accent-emerald-600"
        />
        {/* label + chevron toggle the accordion */}
        <button type="button" onClick={onToggle} className="flex flex-1 items-center gap-2 text-left">
          <span className="flex-1 text-sm font-semibold">{name}</span>
          <span className="text-xs tabular-nums opacity-80">{count}</span>
        </button>
        {/* whole-network overlay toggle (ring in the header's own text colour when on) */}
        {onToggleNetwork && (
          <button
            type="button"
            onClick={onToggleNetwork}
            aria-label={`${networkActive ? "Hide" : "Show"} service network`}
            aria-pressed={networkActive}
            title={`${networkActive ? "Hide" : "Show"} service network`}
            className={`shrink-0 rounded p-1 transition ${
              networkActive ? "ring-1 ring-current" : "opacity-60 hover:opacity-100"
            }`}
          >
            {networkActive ? <RouteOff className="size-4" /> : <RouteIcon className="size-4" />}
          </button>
        )}
        <button type="button" onClick={onToggle} aria-label={expanded ? "Collapse" : "Expand"} className="shrink-0">
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>
      </div>
      {expanded && children}
    </div>
  );
}

export function Filters() {
  const {
    map,
    routeMap,
    tripMap,
    shapesMap,
    stopMap,
    hiddenIds,
    setHiddenIds,
    setSelected,
    activeShapeIds,
    liveShapeIds,
    variantKinds,
    networkModes,
    setNetworkModes,
    modes,
    enabledModes,
    setEnabledModes,
    routeFeed,
  } = React.useContext(MapContext);

  const routes = React.useMemo(
    () => (routeMap ? Array.from(routeMap.values()).sort(compareRouteNumber) : []),
    [routeMap],
  );

  // Group routes by their mode/feed so each gets its own section.
  const routesByFeed = React.useMemo(() => {
    const m = new Map<string, Route[]>();
    for (const route of routes) {
      const feed = routeFeed.get(route.route_id) ?? TRAM_FEED;
      let list = m.get(feed);
      if (!list) m.set(feed, (list = []));
      list.push(route);
    }
    return m;
  }, [routes, routeFeed]);
  const tramRoutes = routesByFeed.get(TRAM_FEED) ?? [];

  const [expandedIds, setExpandedIds] = React.useState<Set<string>>(new Set());
  // Which mode sections are open. Trams starts expanded.
  const [expandedModes, setExpandedModes] = React.useState<Set<string>>(new Set([TRAM_FEED]));
  const toggleMode = (id: string) =>
    setExpandedModes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleNetwork = (id: string) =>
    setNetworkModes((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const toggleEnabledMode = (feed: string) =>
    setEnabledModes((prev) => {
      const next = new Set(prev);
      if (next.has(feed)) next.delete(feed);
      else next.add(feed);
      return next;
    });

  const variantsByRoute = React.useMemo(() => {
    const m = new Map<string, RouteVariant[]>();
    if (!tripMap || !shapesMap) return m;
    // Group trips by route in one pass, then build each route's variants from
    // its own trips (buses have far too many trips for a per-route filter scan).
    const tripsByRoute = new Map<string, Trip[]>();
    tripMap.forEach((trip) => {
      let list = tripsByRoute.get(trip.route_id);
      if (!list) tripsByRoute.set(trip.route_id, (list = []));
      list.push(trip);
    });
    for (const route of routes) {
      m.set(route.route_id, buildVariants(route.route_id, tripsByRoute.get(route.route_id) ?? [], shapesMap, stopMap));
    }
    return m;
  }, [routes, tripMap, shapesMap, stopMap]);

  if (!map || routes.length === 0) return null;

  const allVisible = tramRoutes.every((route) => !hiddenIds.has(route.route_id));
  const someVisible = tramRoutes.some((route) => !hiddenIds.has(route.route_id));

  const toggle = (routeId: string) =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });

  const toggleAll = () =>
    setHiddenIds((prev) => {
      const next = new Set(prev);
      // Only affect tram routes; other modes have their own sections.
      if (allVisible) tramRoutes.forEach((r) => next.add(r.route_id));
      else tramRoutes.forEach((r) => next.delete(r.route_id));
      return next;
    });

  const toggleExpanded = (routeId: string) =>
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(routeId)) next.delete(routeId);
      else next.add(routeId);
      return next;
    });

  const selectVariant = (variant: RouteVariant, route: Route) => {
    if (!map || !shapesMap) return;
    const { shape_id } = variant.trip;
    if (!shape_id) return;
    const shapes = shapesMap.get(shape_id);
    if (!shapes) return;
    const path = shapes
      .slice()
      .sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence)
      .map((s) => ({ lat: s.shape_pt_lat, lng: s.shape_pt_lon }));
    const { polylineColor } = getRouteColors(route);
    const highlight = new google.maps.Polyline({
      map,
      path,
      strokeColor: polylineColor,
      strokeWeight: STROKE.selected,
      zIndex: getZIndex(0, ZIndexLayer.POLYLINE_SELECTED),
    });
    const bounds = new google.maps.LatLngBounds();
    path.forEach((pt) => bounds.extend(pt));
    setSelected((prev) => {
      prev.polylines.forEach((p) => p.setMap(null));
      return { polylines: [highlight], trip: variant.trip };
    });
    map.fitBounds(bounds);
  };

  // Same rich rows for every mode: route icon, variants, per-route toggle, click.
  const routeRows = (list: Route[]) => (
    <ul className="py-1">
      {list.map((route) => (
        <RouteRow
          key={route.route_id}
          route={route}
          checked={!hiddenIds.has(route.route_id)}
          expanded={expandedIds.has(route.route_id)}
          variants={variantsByRoute.get(route.route_id) ?? []}
          activeShapeIds={activeShapeIds}
          liveShapeIds={liveShapeIds}
          variantKinds={variantKinds}
          onToggle={() => toggle(route.route_id)}
          onToggleExpanded={() => toggleExpanded(route.route_id)}
          onSelectVariant={(variant) => selectVariant(variant, route)}
        />
      ))}
    </ul>
  );

  return (
    <Panel className="left-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-72 flex-col overflow-hidden">
      <div className="border-b border-white/10 px-4 py-3">
        <h1 className="text-sm font-semibold">Melbourne Network</h1>
        <p className="text-xs text-zinc-400">{routes.length} routes · live</p>
      </div>
      {/* One section per mode, all rendered identically. */}
      <div className="flex-1 overflow-y-auto">
        <ModeSection
          name="Trams"
          color={COLORS.defaultTram}
          count={tramRoutes.length}
          checked={allVisible}
          indeterminate={someVisible && !allVisible}
          onToggleAll={toggleAll}
          networkActive={networkModes.has(TRAM_FEED)}
          onToggleNetwork={() => toggleNetwork(TRAM_FEED)}
          expanded={expandedModes.has(TRAM_FEED)}
          onToggle={() => toggleMode(TRAM_FEED)}
        >
          {routeRows(tramRoutes)}
        </ModeSection>

        {/* Other GTFS modes (train/bus/coach). The checkbox loads + renders the
            mode; once loaded its routes list exactly like trams. */}
        {modes.map((mode) => {
          const feedRoutes = routesByFeed.get(mode.feed) ?? [];
          const enabled = enabledModes.has(mode.feed);
          return (
            <ModeSection
              key={mode.feed}
              name={mode.label}
              color={mode.color}
              count={feedRoutes.length || mode.routeCount}
              checked={enabled}
              indeterminate={false}
              onToggleAll={() => toggleEnabledMode(mode.feed)}
              expanded={expandedModes.has(mode.feed)}
              onToggle={() => toggleMode(mode.feed)}
            >
              {feedRoutes.length > 0 ? (
                routeRows(feedRoutes)
              ) : (
                <p className="px-4 py-2 text-xs text-zinc-500">
                  {enabled ? "Loading…" : "Turn on to load its routes."}
                </p>
              )}
            </ModeSection>
          );
        })}
      </div>
    </Panel>
  );
}
