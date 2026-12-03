import type { Route } from "@/types/route";
import type { SearchKind } from "@/types/search";
import { Feed } from "@/types/feed";
import { RouteType, Trip } from "@/types/gtfs";
import { ChevronRight, Loader2, Search, X } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Select } from "../components/Select";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { shapeBounds } from "../lib/geo";
import { MODES, primaryFeed } from "../lib/modes";
import { platformStops, stationCode } from "../lib/rail-stations";
import { formatStopName, stopDisplayName } from "../lib/stop-name";
import { getRouteCode } from "../lib/routes";
import { pickRepresentative } from "../lib/route-group";
import { stopSubLabel } from "../lib/search/terms";
import { useSearchHits } from "../hooks/useSearchHits";
import { getName } from "./format";
import {
  ApproximateVehiclesContext,
  GhostVehiclesContext,
  ObservedVehiclesContext,
  PredictedVehiclesContext,
  LayoverVehiclesContext,
  LiveShapesContext,
  MapContext,
  SelectedContext,
  TrackerShapesContext,
  UnplacedShapesContext,
  VehicleContext,
} from "../map/maps";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { StopIcon } from "../components/StopIcon";
import { focusZoom, getFitPadding } from "../hooks/useLayoutMode";
import {
  dummyFleetEntries,
  type FleetEntry,
  idTerms,
  leadNum,
  liveFleetKey,
  matchedUnit,
} from "../lib/search/fleet";
import { parseQuery, scoreTerms, type Score } from "../lib/search/rank";
import { getFleet } from "../lib/fleet";
import { useLiveTrams } from "../lib/live-trams";
import { tramRunIdentity } from "../lib/tram-run";
import {
  fleetResult,
  PlatformHit,
  routeVariantHits,
  RouteVariantHit,
  SearchResult,
  vehicleResult,
} from "./search";
import { routeStatus, variantStatus } from "./status";
import { useFrozenAt, useNow } from "../hooks/useClock";

type RouteResult = Extract<SearchResult, { kind: "route" }>;
type StationResult = Extract<SearchResult, { kind: "station" }>;

// A flat render/keyboard row. A route or station expands into a header row plus one row per variant or
// platform.
type SingleResult = Extract<
  SearchResult,
  { kind: "stop" | "vehicle" | "fleet" }
>;
type Row =
  | { key: string; kind: "stop" | "vehicle" | "fleet"; result: SingleResult }
  | { key: string; kind: "stationHeader"; station: StationResult }
  | {
      key: string;
      kind: "stationPlatform";
      platform: PlatformHit;
      station: StationResult;
    }
  | { key: string; kind: "routeHeader"; route: RouteResult }
  | {
      key: string;
      kind: "routeVariant";
      route: RouteResult;
      v: RouteVariantHit;
    };

// How many rows may be left below the fold before the next page is asked for. Rows, not pixels: rows vary in
// height (a subtext makes one half again as tall).
const NEXT_PAGE_ROWS = 10;

const isSelectable = (row: Row) => row.kind !== "routeHeader";

// Scopes results to one category, and is the source rather than a filter: route and stop are answered by
// /api/search, vehicle is matched locally. "Stop" includes rail stations; "Vehicle" includes not-live fleet
// matches.
type Category = "route" | "stop" | "vehicle";
const CATEGORY_LABELS: Record<Category, string> = {
  route: "Route",
  stop: "Stop",
  vehicle: "Vehicle",
};
/** Stable empties, so the memos downstream keep their identity across renders. */
const EMPTY_TRAM_RUNS = new Map<
  string,
  {
    destination: string;
    routeId: string | null;
    routeNo: string;
    suffix: string;
  }
>();
type LiveFleet = Map<
  string,
  {
    destination: string;
    route: Route | undefined;
    staleSince: string | null;
    suffix: string;
  }
>;

// The search input under the app title (see FilterHeader) and its results: routes, stops and stations from
// /api/search, vehicles matched locally. A route is the wrapper and its variants nest under it. Picking a row
// selects and focuses it exactly as clicking it on the map or in the filter list does.
export function SearchBar({
  focused,
  setFocused,
  fill = false,
  barRef,
  className,
}: {
  // The input row only, not the whole card: FloatingSearch reserves this height from map fits (see
  // getFitPadding) whether or not the results are open, and the row is the same height either way.
  barRef?: React.Ref<HTMLDivElement>;
  // FloatingSearch passes `select-text` (Panel is select-none); the in-sheet mobile call site doesn't, so a
  // press-drag there starts a sheet drag rather than a text selection.
  className?: string;
  // Results fill the available height (mobile full-screen) rather than a bounded dropdown.
  fill?: boolean;
  // Owned by FloatingSearch so it can switch the mobile layout to full-screen search on focus.
  focused: boolean;
  setFocused: (v: boolean) => void;
}) {
  const {
    map,
    routeMap,
    shapeDetails,
    ensureRouteShapes,
    ensureShapeDetails,
    shapesMap,
  } = React.useContext(MapContext);
  // So buildVehicleIndex rebuilds against the instant when the picker freezes or clears; null is live.
  const frozenAt = useFrozenAt();
  const { setSelected } = React.useContext(SelectedContext);
  // Shapes with a live vehicle right now, for the status dots (see variantStatus).
  const liveShapeIds = React.useContext(LiveShapesContext);
  const trackerShapeIds = React.useContext(TrackerShapesContext);
  const unplacedShapeIds = React.useContext(UnplacedShapesContext);
  // Trams the sweep placed rather than the feed: their dot says running, not live (see liveStatus).
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const predictedIds = React.useContext(PredictedVehiclesContext);
  const ghostIds = React.useContext(GhostVehiclesContext);
  const observedIds = React.useContext(ObservedVehiclesContext);
  const layoverIds = React.useContext(LayoverVehiclesContext);
  const vehicleMap = React.useContext(VehicleContext);

  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<Category>("route");
  // Routes, stations and stops come from /api/search: shape detail is fetched per selection and the stop map
  // only covers the modes switched on, so there is nothing complete to index here. Scoped to the chosen
  // category, so a route search doesn't carry 28,884 stops.
  const searchKind: SearchKind = category;

  const [active, setActive] = React.useState(-1); // highlighted row (keyboard or hover)
  // What set the current highlight: a hover clears when the pointer leaves the row, a keyboard highlight
  // persists.
  const activeSource = React.useRef<"mouse" | "keyboard">("keyboard");
  // Rows scrolling under a stationary cursor (scrollIntoView, a wheel) fire mouseover/leave at the same
  // coordinates, which would hijack the keyboard highlight; a hover only counts when the pointer actually
  // moved.
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (e: React.MouseEvent) =>
    !lastPointer.current ||
    lastPointer.current.x !== e.clientX ||
    lastPointer.current.y !== e.clientY;
  const hoverRow = (i: number, e: React.MouseEvent) => {
    if (!pointerMoved(e)) return;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    activeSource.current = "mouse";
    setActive(i);
  };
  // Drops a pointer-driven highlight on a real move; a keyboard highlight stays.
  const leaveRow = (e: React.MouseEvent) => {
    if (!pointerMoved(e)) return;
    if (activeSource.current === "mouse") setActive(-1);
  };
  const inputRef = React.useRef<HTMLInputElement>(null);
  // Ids for the combobox/tree ARIA wiring: the popup (aria-controls) and each row (the input's
  // aria-activedescendant, a virtual focus while real focus stays in the input).
  const baseId = React.useId();
  const listId = `${baseId}-list`;
  const optId = (i: number) => `${baseId}-opt-${i}`;
  // Scrolled into view on keyboard nav only; a hover shouldn't yank a partly visible row under the cursor.
  const activeRef = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (active >= 0 && activeSource.current === "keyboard")
      activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  // The parents (route / station) the user flipped from their auto default (see `expanded`), tagged with the
  // query so they reset when it changes.
  const [expandOverride, setExpandOverride] = React.useState<{
    keys: Set<string>;
    q: string;
  }>({ q: "", keys: new Set() });

  // Advances the status dots' "running now / upcoming" (matches Filters).
  const now = useNow(30_000);

  // Always empty: it held the sweep's headboard per tram (the only source of "3a" rather than "3"; GTFS-R
  // states a trip, not a headboard), emptied when TramTracker was switched off and not rewired since. A tram
  // row reads from its live vehicle like every other mode's.
  const sweptTrams = EMPTY_TRAM_RUNS;

  // Deferred so fast typing never blocks the input from painting.
  const deferredQuery = React.useDeferredValue(query);

  // The sweep names trams GTFS-R doesn't report (53 of 280 on 28 Nov 2026); searched by fleet number they
  // become fleet rows, which take their route and destination from here. Polled only while a vehicle search
  // is typed.
  const liveTrams = useLiveTrams(
    searchKind === "vehicle" && deferredQuery.trim() !== "",
  );
  const liveFleet = React.useMemo<LiveFleet>(() => {
    const fleet: LiveFleet = new Map();
    const tramRoutes = new Map<string, Route>();
    for (const route of routeMap?.values() ?? [])
      if (route.type === RouteType.Tram)
        tramRoutes.set(getRouteCode(route) ?? "", route);
    const ids = new Set([
      ...liveTrams.byFleet.keys(),
      ...liveTrams.unplaced.keys(),
    ]);
    for (const id of ids) {
      const identity = tramRunIdentity(id, liveTrams, {
        routeMap,
        shapeDetails,
      });
      if (!identity) continue;
      fleet.set(id, {
        destination: identity.destination,
        route: tramRoutes.get(identity.routeNo),
        staleSince: identity.staleSince,
        suffix: identity.suffix,
      });
    }
    return fleet;
  }, [liveTrams, routeMap, shapeDetails]);
  const { answered, hasMore, hits, loading, loadMore } = useSearchHits(
    deferredQuery,
    searchKind,
  );

  // Wire hits → rows. A route arrives as its route_ids (colour, name and type are in the route map), with
  // variants built from whatever shapes have been fetched (none until opened). A stop arrives whole, since
  // the stop map lacks modes switched off.
  const serverResults = React.useMemo<SearchResult[]>(() => {
    const out: SearchResult[] = [];
    for (const hit of hits) {
      if (hit.kind === "stop") {
        out.push({
          kind: "stop",
          key: `stop:${hit.stop.id}`,
          label: formatStopName(hit.stop.name ?? ""),
          sub: stopSubLabel(hit.stop),
          stop: hit.stop,
        });
        continue;
      }
      if (hit.kind === "station") {
        out.push({
          kind: "station",
          key: `station:${hit.id}`,
          label: hit.name,
          station: {
            id: hit.id,
            name: hit.name,
            stopIds: hit.stops.map((stop) => stop.id),
            stops: hit.stops,
          },
          // Coded platforms only, the same rule as the station panel.
          platforms: platformStops(hit.stops).map((stop) => ({
            key: `platform:${stop.id}`,
            label: `Platform ${stop.platformCode}`,
            stop,
          })),
        });
        continue;
      }
      if (hit.kind === "vehicle") {
        // The hit names the vehicle; the snapshot already held resolves what changes between polls. A vehicle
        // gone from the feed since isn't a row.
        const row = vehicleResult(hit, {
          approximateIds,
          predictedIds,
          ghostIds,
          observedIds,
          at: frozenAt,
          layoverIds,
          routeMap,
          sweptTrams,
          vehicleMap,
        });
        if (row) out.push(row);
        continue;
      }
      // The representative: the member whose long name most agree on, as the filter list picks it.
      const members = hit.routeIds
        .map((routeId) => routeMap?.get(routeId as Route["id"]))
        .filter((route): route is Route => !!route);
      if (members.length === 0) continue; // a route_id this client has never heard of
      const route = pickRepresentative(members, (m) => m.longName ?? "");
      const long = route.longName ?? "";
      // `matched` is set when the query named a destination rather than the route, and then only those
      // variants show ("Flinders St" under route 16 is one variant, not all eight). An identity match shows
      // them all.
      const named = hit.matched?.length ? new Set(hit.matched) : null;
      const variants = named
        ? hit.variants.filter((variant) => named.has(variant.key))
        : hit.variants;
      out.push({
        kind: "route",
        key: `route:${hit.routeIds.join(",")}`,
        label: getRouteCode(route) ?? "",
        matched: hit.matched,
        name: long ? getName(route.type, long) : null,
        route,
        variants: routeVariantHits(variants),
      });
    }
    return out;
  }, [
    hits,
    routeMap,
    vehicleMap,
    sweptTrams,
    approximateIds,
    predictedIds,
    ghostIds,
    observedIds,
    layoverIds,
    frozenAt,
  ]);

  // Not-running fleet numbers, matched against the compiled-in roster. The server doesn't list them: they are
  // static, and "running" means the client's live view, which includes sweep-only trams.
  const liveFleetIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const result of serverResults) {
      if (result.kind !== "vehicle") continue;
      // A metro set reports as one id ("9001M-9901M") but the roster lists its cars, so split it, or every
      // running HCMT also appeared as a not-running dummy.
      const vehicleId = result.vehicle.vehicle?.id ?? "";
      const fleet = getFleet(result.route.type, vehicleId);
      const carIds = fleet?.ids?.map((car) => car.id) ?? [];
      for (const term of idTerms([vehicleId, ...carIds], /-/))
        ids.add(liveFleetKey(result.route.type, term.t));
    }
    return ids;
  }, [serverResults]);
  const dummyResults = React.useMemo(() => {
    if (category !== "vehicle") return [];
    // Against the query the live hits answer, not what has been typed: mixing a stale live list with a fresh
    // roster is a list of neither.
    const parsed = parseQuery(answered);
    if (!parsed.q) return [];
    const out: { entry: FleetEntry; result: SearchResult; score: Score }[] = [];
    for (const entry of dummyFleetEntries(parsed.q, liveFleetIds)) {
      const score = scoreTerms(entry.terms, parsed);
      const result = score && fleetResult(entry);
      if (score && result) out.push({ entry, result, score });
    }
    return out;
  }, [category, answered, liveFleetIds]);

  // A tram TramTracker names without a run gets its destination from its route's representative shape,
  // which tramRunIdentity reads only once loaded.
  React.useEffect(() => {
    const routeIds = dummyResults.flatMap(({ entry }) => {
      if (entry.routeType !== RouteType.Tram) return [];
      const live = liveFleet.get(entry.vehicleId);
      return live?.route && !live.destination ? [live.route.id] : [];
    });
    if (routeIds.length) void ensureRouteShapes(routeIds);
  }, [dummyResults, liveFleet, ensureRouteShapes]);

  // One list: the server's live hits arrive ranked; roster rows are ranked here and merged in, so a
  // not-running vehicle sits in its natural position (by class, then unit, then id).
  const filtered = React.useMemo(() => {
    if (dummyResults.length === 0) return serverResults;
    const parsed = parseQuery(answered);
    const unitOf = (result: SearchResult) =>
      result.kind === "fleet"
        ? matchedUnit(
            (result.fleet.ids ?? []).map((car) => car.unit.toLowerCase()),
            parsed.q,
          )
        : "";
    const classOf = (result: SearchResult) =>
      result.kind === "fleet"
        ? (result.fleet.name ?? result.fleet.label ?? "").toLowerCase()
        : result.kind === "vehicle"
          ? (
              getFleet(result.route.type, result.vehicle.vehicle?.id ?? "")
                ?.name ?? ""
            ).toLowerCase()
          : "";
    const numberOf = (result: SearchResult) =>
      result.kind === "fleet"
        ? leadNum(result.label)
        : result.kind === "vehicle"
          ? leadNum(result.vehicle.vehicle?.id)
          : 0;
    return [...serverResults, ...dummyResults.map(({ result }) => result)].sort(
      (a, b) =>
        classOf(a).localeCompare(classOf(b)) ||
        unitOf(a).localeCompare(unitOf(b), undefined, { numeric: true }) ||
        numberOf(a) - numberOf(b) ||
        a.key.localeCompare(b.key),
    );
  }, [serverResults, dummyResults, answered]);
  const q = deferredQuery.trim().toLowerCase();
  // Open by default: a lone parent, else only routes matched via a child (a variant headsign) so the matching
  // variant is visible.
  const autoExpand = React.useMemo(() => {
    const parents = filtered.filter(
      (r) => r.kind === "route" || r.kind === "station",
    );
    const set = new Set<string>();
    if (parents.length === 1) {
      set.add(parents[0].key);
    } else {
      // `matched` is set exactly when the query named a destination (see /api/search).
      for (const r of parents)
        if (r.kind === "route" && r.matched) set.add(r.key);
    }
    return set;
  }, [filtered]);
  // The auto default with the user's per-query toggles flipped in.
  const expanded = React.useMemo(() => {
    const set = new Set(autoExpand);
    if (expandOverride.q === q)
      for (const key of expandOverride.keys) {
        if (set.has(key)) set.delete(key);
        else set.add(key);
      }
    return set;
  }, [autoExpand, expandOverride, q]);
  // Recorded as a manual override for the current query. The parent's row index is unchanged, so the
  // highlight stays on it.
  const toggleCollapse = React.useCallback(
    (key: string) => {
      setExpandOverride((prev) => {
        const keys = prev.q === q ? new Set(prev.keys) : new Set<string>();
        if (keys.has(key)) keys.delete(key);
        else keys.add(key);
        return { q, keys };
      });
    },
    [q],
  );
  // A route/station expands into a header plus its child rows.
  const rows = React.useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const r of filtered) {
      if (r.kind === "route") {
        out.push({ key: r.key, kind: "routeHeader", route: r });
        if (expanded.has(r.key))
          for (const v of r.variants)
            out.push({ key: v.key, kind: "routeVariant", route: r, v });
      } else if (r.kind === "station") {
        out.push({ key: r.key, kind: "stationHeader", station: r });
        if (expanded.has(r.key))
          for (const platform of r.platforms)
            out.push({
              key: platform.key,
              kind: "stationPlatform",
              station: r,
              platform,
            });
      } else {
        out.push({ key: r.key, kind: r.kind, result: r });
      }
    }
    return out;
  }, [filtered, expanded]);

  // Ask for the next page once NEXT_PAGE_ROWS are left below the fold. A scroll handler, not a sentinel,
  // because the <ul> is the scroll container. Remaining rows = remaining scroll ÷ mean row height, since rows
  // vary.
  const onResultsScroll = (event: React.UIEvent<HTMLUListElement>) => {
    if (!hasMore) return;
    const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
    const rowHeight = scrollHeight / Math.max(1, rows.length);
    const remaining = (scrollHeight - scrollTop - clientHeight) / rowHeight;
    if (remaining <= NEXT_PAGE_ROWS) loadMore();
  };

  const open = focused && query.trim().length > 0;

  // Fit a trip's shape into view like the filter list does (deferred a frame: the details view republishes
  // the sheet mid height first, see selectVariant).
  const fitTrip = React.useCallback(
    async (trip: Trip, variantShapeIds: string[]) => {
      // The hit named every shape of this variant, so the lazy fetch needn't ask for the whole route (see
      // Selected.variantShapeIds).
      setSelected({ trip, variantShapeIds });
      const shapeId = trip.shape_id;
      if (!map || !shapeId) return;
      // The one place a search result costs a request: the geometry is needed only now, to frame the pick.
      // Already-drawn geometry, then the store, then fetch: search reaches routes whose feed was never
      // downloaded.
      const path =
        shapesMap?.get(shapeId) ??
        shapeDetails.get(shapeId)?.path ??
        (await ensureShapeDetails([shapeId]))[0]?.path;
      const bounds = path && shapeBounds(path);
      if (bounds)
        requestAnimationFrame(() =>
          map.fitBounds(bounds, { padding: getFitPadding() }),
        );
    },
    [map, shapesMap, shapeDetails, ensureShapeDetails, setSelected],
  );

  const selectRow = React.useCallback(
    (row: Row) => {
      if (!isSelectable(row)) return; // headers aren't selectable
      setActive(-1);
      // Keep the query so the user can refine; just close the dropdown.
      setFocused(false);
      if (row.kind === "routeVariant")
        return void fitTrip(row.v.trip, row.v.variant.shapeIds);
      if (row.kind === "stationPlatform") {
        // The stop-focus effect flies to it.
        setSelected({ stop: row.platform.stop });
        return;
      }
      if (row.kind === "stationHeader") {
        setSelected({ station: row.station.station });
        if (map) {
          const b = new maplibregl.LngLatBounds();
          for (const s of row.station.station.stops)
            if (s.lat != null && s.lon != null) b.extend([s.lon, s.lat]);
          if (!b.isEmpty())
            requestAnimationFrame(() =>
              map.fitBounds(b, {
                padding: getFitPadding(),
                maxZoom: focusZoom(),
              }),
            );
        }
        return;
      }
      if (row.result.kind === "vehicle") {
        // useVehicleFollow flies to and follows it.
        setSelected({ vehicle: row.result.vehicle });
        return;
      }
      if (row.result.kind === "fleet") {
        // A not-live fleet number: the fleet panel shows its class and, for trams, locates it via
        // TramTracker.
        setSelected({
          fleet: {
            vehicleId: row.result.vehicleId,
            routeType: row.result.routeType,
          },
        });
        return;
      }
      // The stop-focus effect (app/map/stops.tsx) flies to it. TramTracker-only stops have records too (`tt:`
      // stops).
      setSelected({ stop: row.result.stop });
    },
    [map, fitTrip, setSelected, setFocused],
  );

  const firstSelectable = React.useCallback(
    () => rows.findIndex(isSelectable),
    [rows],
  );
  // The collapsible-parent key at a row index (route header, or a station with platforms), else null.
  const parentKeyAt = (idx: number): string | null => {
    const row = rows[idx];
    if (!row) return null;
    if (row.kind === "routeHeader") return row.route.key;
    if (row.kind === "stationHeader" && row.station.platforms.length)
      return row.station.key;
    return null;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (query) setQuery("");
      else inputRef.current?.blur();
      return;
    }
    if (!open || rows.length === 0) return;
    // Arrow nav lands on every row, headers included, so a parent can be reached and toggled.
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeSource.current = "keyboard";
      setActive((a) => (a + 1 < rows.length ? a + 1 : a < 0 ? 0 : a));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeSource.current = "keyboard";
      setActive((a) => (a > 0 ? a - 1 : a));
    } else if (e.key === "ArrowRight") {
      const key = parentKeyAt(active);
      if (key && !expanded.has(key)) {
        e.preventDefault();
        toggleCollapse(key);
      }
    } else if (e.key === "ArrowLeft") {
      const key = parentKeyAt(active);
      if (key && expanded.has(key)) {
        e.preventDefault();
        toggleCollapse(key);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const idx = active >= 0 ? active : firstSelectable();
      const row = rows[idx];
      if (!row) return;
      // A route header has no selection of its own, so Enter toggles it.
      if (row.kind === "routeHeader") toggleCollapse(row.route.key);
      else selectRow(row);
    }
  };

  // One row's inner content; the <li> wrapper and ref are added below. `id` and `level` feed the ARIA.
  const renderInner = (row: Row, i: number) => {
    const id = optId(i);
    const level =
      row.kind === "routeVariant" || row.kind === "stationPlatform" ? 2 : 1;
    if (row.kind === "routeHeader")
      return (
        <RouteHeaderRow
          active={i === active}
          expanded={expanded.has(row.route.key)}
          id={id}
          liveShapeIds={liveShapeIds}
          now={now}
          onMouseLeave={leaveRow}
          onMouseMove={(e) => hoverRow(i, e)}
          onToggle={() => toggleCollapse(row.route.key)}
          route={row.route}
          trackerShapeIds={trackerShapeIds}
          unplacedShapeIds={unplacedShapeIds}
        />
      );
    let stationExpanded: boolean | undefined;
    let stationToggle: (() => void) | undefined;
    if (row.kind === "stationHeader" && row.station.platforms.length) {
      const key = row.station.key;
      stationExpanded = expanded.has(key);
      stationToggle = () => toggleCollapse(key);
    }
    return (
      <RowButton
        active={i === active}
        expanded={stationExpanded}
        id={id}
        level={level}
        liveFleet={liveFleet}
        liveShapeIds={liveShapeIds}
        now={now}
        onMouseLeave={leaveRow}
        onMouseMove={(e) => hoverRow(i, e)}
        onSelect={() => selectRow(row)}
        onToggle={stationToggle}
        row={row}
        trackerShapeIds={trackerShapeIds}
        unplacedShapeIds={unplacedShapeIds}
      />
    );
  };
  // role="none": the treeitem role is on the inner button so aria-activedescendant can target it.
  const rowLi = (row: Row, i: number) => (
    <li key={row.key} ref={i === active ? activeRef : undefined} role="none">
      {renderInner(row, i)}
    </li>
  );
  // A parent's children are wrapped in a py-1 sub-list to set the group off, like RouteVariants. The flat
  // `rows` indices are kept for keyboard nav.
  const resultItems: React.ReactNode[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    resultItems.push(rowLi(row, i));
    const childKind =
      row.kind === "routeHeader"
        ? "routeVariant"
        : row.kind === "stationHeader"
          ? "stationPlatform"
          : null;
    if (!childKind) continue;
    const kids: number[] = [];
    let j = i + 1;
    while (j < rows.length && rows[j].kind === childKind) kids.push(j++);
    if (kids.length) {
      resultItems.push(
        <li key={`${row.key}\x1fkids`} role="none">
          <ul role="group">{kids.map((idx) => rowLi(rows[idx], idx))}</ul>
        </li>,
      );
      i = j - 1;
    }
  }

  return (
    <div
      // `fill` (mobile in-sheet, focused): grow to fill the sheet.
      className={cn(
        "flex min-h-0 w-full flex-col",
        fill && "flex-1",
        className,
      )}
      // Blur closes the dropdown; a row's onMouseDown preventDefault keeps focus, so its click lands first.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setFocused(false);
      }}
    >
      <div
        className="flex w-full shrink-0 items-center gap-2 px-4 pb-2 md:pt-2"
        ref={barRef}
      >
        {/* The category icon sits inside its field as the search icon sits inside the input. */}
        <Select
          className="shrink-0 compact:min-h-7"
          label="Search category"
          onChange={(v) => {
            setCategory(v as Category);
            setActive(-1);
          }}
          options={(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => ({
            value: c,
            label: CATEGORY_LABELS[c],
          }))}
          value={category}
        />
        <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded bg-ptv-black-20 px-2 py-1.5 compact:min-h-7">
          <Icon className="shrink-0 opacity-60" icon={Search} />
          <input
            aria-activedescendant={
              open && active >= 0 ? optId(active) : undefined
            }
            aria-autocomplete="list"
            aria-controls={open ? listId : undefined}
            aria-expanded={open}
            aria-haspopup="tree"
            aria-label="Search"
            className="w-full truncate bg-transparent text-sm outline-none placeholder:text-ptv-mid-grey compact:text-xs [&::-webkit-search-cancel-button]:hidden"
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(-1);
              setFocused(true); // typing re-opens after a selection closed it
            }}
            onClick={() => setFocused(true)} // clicking back into it re-opens the dropdown
            onFocus={() => setFocused(true)}
            // Combobox with a tree popup: focus stays in the input and aria-activedescendant tracks the
            // highlighted row (WAI-ARIA Combobox + Tree View patterns).
            onKeyDown={onKeyDown}
            placeholder={`Search ${CATEGORY_LABELS[category].toLowerCase()}s…`}
            ref={inputRef}
            role="combobox"
            type="search"
            // `truncate`, not the dead standalone v4 `text-ellipsis` (see the Marquee note).
            value={query}
          />
          {(query || fill) && (
            <button
              aria-label={query ? "Clear search" : "Close search"}
              className="shrink-0 opacity-60 hover:opacity-100"
              // preventDefault keeps focus on the input. Clears the query, or, when already empty (only shown
              // in mobile full-screen), closes the search.
              onMouseDown={(e) => {
                e.preventDefault();
                if (query) {
                  setQuery("");
                  setActive(-1);
                } else {
                  setFocused(false);
                  inputRef.current?.blur();
                }
              }}
              type="button"
            >
              <Icon icon={X} />
            </button>
          )}
        </div>
      </div>

      {open && (
        <ul
          aria-label="Search results"
          className={`flex min-h-0 flex-col overflow-y-auto overscroll-contain gap-1 p-2 pt-0 ${
            fill
              ? "flex-1"
              : "max-h-[calc(10*var(--list-row-h)+9*var(--spacing))]"
          }`}
          id={listId}
          // Capped at a whole number of rows (ten), like every list (--list-row-h); n rows have n−1 gaps. A
          // flat max-h-72 clipped the eleventh row through the middle.
          onScroll={onResultsScroll}
          role="tree"
        >
          {rows.length === 0 ? (
            <li
              className="flex justify-center p-2 text-subheading text-base compact:text-sm"
              role="none"
            >
              {loading ? "Searching…" : "No matches"}
            </li>
          ) : (
            <>
              {resultItems}
              {/* Driven by what the server returned, not what is on screen: routes expand into variants and
                  the vehicle list has the roster merged in. */}
              {hasMore && (
                <li className="flex justify-center p-2" role="none">
                  <Loader2
                    aria-label="Loading more results"
                    className="size-4 shrink-0 animate-spin text-subheading"
                  />
                </li>
              )}
            </>
          )}
        </ul>
      )}
    </div>
  );
}

// The route wrapper: its name and aggregate status. Not selectable ("the route" is ambiguous between its
// variants), so a click toggles its variants instead, with a chevron like RouteRow's.
function RouteHeaderRow({
  id,
  route,
  active,
  onMouseMove,
  onMouseLeave,
  expanded,
  onToggle,
  liveShapeIds,
  trackerShapeIds,
  unplacedShapeIds,
  now,
}: {
  active: boolean;
  expanded: boolean;
  id: string;
  liveShapeIds: Set<string>;
  now: number;
  onMouseLeave: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onToggle: () => void;
  route: RouteResult;
  trackerShapeIds: Set<string>;
  unplacedShapeIds: Set<string>;
}) {
  // Steps with the row's own text, as in RouteRow.
  const iconSize = useRowIconSize();
  return (
    <button
      // Highlight comes only from `active` (keyboard or hover, whichever moved last), not :hover, so one row
      // at a time.
      aria-expanded={expanded}
      // Combobox popup item: role=treeitem + id for aria-activedescendant; tabIndex=-1 so Tab leaves the
      // widget while the input keeps focus.
      aria-level={1}
      aria-selected={active}
      className={`group flex min-h-(--list-row-h) w-full cursor-pointer items-center gap-1 rounded px-2 pl-3 text-left text-sm font-semibold compact:text-xs ${active ? "bg-hover" : ""}`}
      id={id}
      // onMouseDown + preventDefault so toggling doesn't blur the input and close the list.
      onMouseDown={(e) => {
        e.preventDefault();
        onToggle();
      }}
      onMouseLeave={onMouseLeave}
      onMouseMove={onMouseMove}
      role="treeitem"
      tabIndex={-1}
      type="button"
    >
      {/* w-10 once the badge steps up: an lg badge is 38.5px and would overflow w-9 into the gap. */}
      <span className="flex w-10 shrink-0 justify-center compact:w-9">
        {/* The route's main icon (no variant suffix) with its night marker, like RouteRow; suffixes are on
            the variant rows. */}
        <RouteIcon route={route.route} showNightRoute size={iconSize} />
      </span>
      <Marquee className="w-0 flex-1">{route.name ?? route.label}</Marquee>
      <Icon
        className={cn("shrink-0 transition", expanded && "rotate-90")}
        icon={ChevronRight}
      />
      <StatusDot
        status={routeStatus(
          route.variants.map((v) => v.variant),
          liveShapeIds,
          trackerShapeIds,
          unplacedShapeIds,
          now,
        )}
      />
    </button>
  );
}

function RowButton({
  id,
  level,
  row,
  active,
  onMouseMove,
  onMouseLeave,
  onSelect,
  expanded,
  onToggle,
  liveShapeIds,
  trackerShapeIds,
  unplacedShapeIds,
  now,
  liveFleet,
}: {
  active: boolean;
  // Only for a station header with platforms: a chevron that toggles its children without selecting the row.
  expanded?: boolean;
  id: string;
  level: number;
  // Running trams by fleet number, so a tram row GTFS-R doesn't report can show its route and destination.
  liveFleet: Map<
    string,
    {
      destination: string;
      route: Route | undefined;
      staleSince: string | null;
      suffix: string;
    }
  >;
  liveShapeIds: Set<string>;
  now: number;
  onMouseLeave: (e: React.MouseEvent) => void;
  onMouseMove: (e: React.MouseEvent) => void;
  onSelect: () => void;
  onToggle?: () => void;
  row: Exclude<Row, { kind: "routeHeader" | "separator" }>;
  trackerShapeIds: Set<string>;
  unplacedShapeIds: Set<string>;
}) {
  // Child rows indent (pl-8) under their header, like RouteVariants; top-level rows keep the standard inset.
  const nested = row.kind === "routeVariant" || row.kind === "stationPlatform";
  // 14px text keeps the lg badge, 12px md; shared by every kind so a mixed list stays one size.
  const iconSize = useRowIconSize();
  let icon: React.ReactNode;
  let primary: string;
  let secondary: string | null = null;
  let dot: React.ReactNode = null;

  if (row.kind === "routeVariant") {
    icon = (
      <RouteIcon
        route={row.route.route}
        size={iconSize}
        suffix={row.v.suffix}
      />
    );
    primary = row.v.headsign;
    secondary = row.v.direction;
    dot = (
      <StatusDot
        status={variantStatus(
          row.v.variant,
          liveShapeIds,
          trackerShapeIds,
          unplacedShapeIds,
          now,
        )}
      />
    );
  } else if (row.kind === "stationHeader") {
    // Station badge: its code (e.g. "MCE") in the metro colour.
    icon = (
      <RouteIcon
        code={stationCode(row.station.station.id)}
        routeType={RouteType.UrbanRail}
        size={iconSize}
      />
    );
    primary = row.station.label;
  } else if (row.kind === "stationPlatform") {
    const pf = row.platform.stop;
    const feed =
      MODES.find((m) => pf.modes?.includes(m.feed))?.feed ?? Feed.Train;
    icon = <StopIcon className="size-5 compact:size-4" feed={feed} />;
    primary = row.platform.label;
  } else if (row.result.kind === "vehicle") {
    // A sweep tram has no trip, so its headboard supplies the headsign and variant; only consulted when the
    // trip supplied none.
    const live = liveFleet.get(row.result.vehicle.vehicle?.id ?? "");
    icon = (
      <RouteIcon
        route={row.result.route}
        size={iconSize}
        suffix={
          row.result.primary
            ? row.result.suffix
            : (live?.suffix ?? row.result.suffix)
        }
      />
    );
    primary = row.result.primary || live?.destination || "N/A";
    secondary = row.result.secondary;
    // UNSCHEDULED (amber) for an off-schedule run, as in the filter list.
    dot = <StatusDot status={row.result.status} />;
  } else if (row.result.kind === "fleet") {
    // A fleet dummy (not in GTFS-R): for a tram the sweep usually has its route and destination; otherwise
    // the bare fleet identity (RouteIcon's N/A badge, N/A primary). Trams only: a bare number isn't unique
    // across modes (7006 is a G-class tram and a V/Line Sprinter, which drew the Sprinter as "59 Flinders
    // Street Station"). Same reason liveFleetKey scopes by mode.
    const live =
      row.result.routeType === RouteType.Tram
        ? liveFleet.get(row.result.vehicleId)
        : undefined;
    icon =
      live?.route !== undefined ? (
        <RouteIcon route={live.route} size={iconSize} suffix={live.suffix} />
      ) : (
        <RouteIcon routeType={row.result.routeType} size={iconSize} />
      );
    primary = live?.destination || row.result.primary || "N/A";
    secondary = row.result.secondary;
  } else {
    const { stop } = row.result;
    // No GTFS stop: a stop only TramTracker serves, so it is a tram stop rather than StopIcon's unknown red.
    icon = stop ? (
      <StopIcon
        className="size-5 compact:size-4"
        feed={primaryFeed(stop.modes)}
      />
    ) : (
      <StopIcon className="size-5 compact:size-4" feed={Feed.Tram} />
    );
    // The name the map shows (TramTracker's, or the feed's in debug mode); resolved here because debug is a
    // live toggle.
    primary = stop ? stopDisplayName(stop) : row.result.label;
    secondary = row.result.sub;
  }

  return (
    <button
      // Single-line rows are one list row tall (--list-row-h) plus padding. A row with a subtext keeps its
      // own min-h-12/compact:min-h-10 (not a whole multiple of the row height). Highlight comes only from
      // `active`, as in RouteHeaderRow.
      aria-expanded={expanded}
      // See RouteHeaderRow. aria-expanded only for a station header with platforms.
      aria-level={level}
      aria-selected={active}
      className={`group flex w-full items-center gap-1 rounded px-2 text-left text-sm font-semibold compact:text-xs ${
        secondary
          ? "min-h-12 py-1 compact:min-h-10 compact:py-0.5"
          : "min-h-(--list-row-h) py-1 compact:py-0.5"
      } ${nested ? "pl-8" : "pl-3"} ${active ? "bg-hover" : ""}`}
      id={id}
      // Select before the input's blur closes the list.
      onMouseDown={(e) => {
        e.preventDefault();
        onSelect();
      }}
      onMouseLeave={onMouseLeave}
      onMouseMove={onMouseMove}
      role="treeitem"
      tabIndex={-1}
      type="button"
    >
      <span className="flex w-9 shrink-0 justify-center">{icon}</span>
      {secondary ? (
        <span className="flex min-w-0 flex-1 flex-col justify-center leading-tight">
          <Marquee className="block w-full">{primary}</Marquee>
          <Marquee className="block w-full text-sm font-normal text-ptv-mid-grey compact:text-xs">
            {secondary}
          </Marquee>
        </span>
      ) : (
        <Marquee className="w-0 flex-1">{primary}</Marquee>
      )}
      {onToggle && (
        <span
          // stopPropagation so the chevron toggles rather than selects; onMouseDown fires before the input's
          // blur.
          aria-expanded={expanded}
          aria-label={expanded ? "Collapse" : "Expand"}
          className="flex shrink-0 items-center"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            onToggle();
          }}
          role="button"
          tabIndex={-1}
        >
          <Icon
            className={cn("transition", expanded && "rotate-90")}
            icon={ChevronRight}
          />
        </span>
      )}
      {dot && <span className="flex shrink-0 items-center">{dot}</span>}
    </button>
  );
}
