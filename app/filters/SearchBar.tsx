import type { Route } from "@/types/route";
import type { SearchKind } from "@/types/search";
import { Feed } from "@/types/feed";
import { RouteType, Trip } from "@/types/gtfs";
import { ChevronRight, Search, X } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Select } from "../components/Select";
import { StatusDot } from "../components/StatusDot";
import { cn } from "../lib/cn";
import { shapeBounds } from "../lib/geo";
import { useLiveTrams } from "../lib/live-trams";
import { tramRunIdentity } from "../lib/tram-run";
import { MODES } from "../lib/modes";
import { platformStops, stationCode } from "../lib/rail-stations";
import { formatStopName, stopDisplayName } from "../lib/stop-name";
import { getRouteCode } from "../lib/routes";
import { pickRepresentative } from "../lib/route-group";
import { stopSubLabel } from "../lib/search/terms";
import { useSearchHits } from "../hooks/useSearchHits";
import { getName } from "./format";
import {
  ApproximateVehiclesContext,
  LayoverVehiclesContext,
  LiveShapesContext,
  MapContext,
  SelectedContext,
  TrackerShapesContext,
  VehicleContext,
} from "../map/maps";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { StopIcon } from "../components/StopIcon";
import { focusZoom, getFitPadding } from "../hooks/useLayoutMode";
import {
  buildVehicleIndex,
  dummyFleetEntries,
  liveFleetKey,
  PlatformHit,
  routeVariantHits,
  RouteVariantHit,
  searchIndex,
  SearchResult,
} from "./search";
import { routeStatus, variantStatus } from "./status";
import { useFrozenAt, useNow } from "../hooks/useClock";

type RouteResult = Extract<SearchResult, { kind: "route" }>;
type StationResult = Extract<SearchResult, { kind: "station" }>;

// A flat render/keyboard row. A route or station expands into a header row plus one nested row per child
// (variant / platform), so it's the searchable unit and its parts sit beneath it.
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

// Route headers (labels) aren't selectable — keyboard nav and clicks skip them.
const isSelectable = (row: Row) => row.kind !== "routeHeader";

// The dropdown left of the input scopes results to one category. "Stop" covers rail stations too;
// "Vehicle" covers both live vehicles and not-live "dummy" fleet matches.
//
// It is now the SOURCE, not a filter over a combined list: route and stop are answered by
// /api/search (one request, scoped to the category) and vehicle is matched locally. The groups were
// never interleaved anyway — see RESULT_GROUPS.
type Category = "route" | "stop" | "vehicle";
const CATEGORY_LABELS: Record<Category, string> = {
  route: "Route",
  stop: "Stop",
  vehicle: "Vehicle",
};
// The search input under the app title (see FilterHeader), with a results dropdown over stops, rail
// stations and routes — all matched in-memory against the already-loaded base data (no backend). Routes are
// grouped: the route is the wrapper, its variants (destinations) nest under it. Picking any row selects +
// focuses it exactly like clicking it on the map / in the filter list.
export function SearchBar({
  focused,
  setFocused,
  fill = false,
  barRef,
  className,
}: {
  // The INPUT ROW only, not the whole card. FloatingSearch reserves this height from map fits so a
  // focused stop can't be panned underneath the search (see getFitPadding), and it wants the bar's
  // height whether or not the results are open — the row is `shrink-0` and always rendered, so it is
  // the same height either way, while the card grows by the dropdown. Measuring the card instead meant
  // the reservation had to be abandoned whenever the dropdown could be open.
  barRef?: React.Ref<HTMLDivElement>;
  // Extra classes for the root. FloatingSearch passes `select-text` because Panel is select-none and this
  // is a text field; the in-sheet (mobile) call site deliberately doesn't, so the sheet keeps its own
  // selection rules — a press-drag there must start a sheet drag, not a text selection.
  className?: string;
  // Results fill the available height (mobile full-screen) rather than a bounded dropdown (desktop panel).
  fill?: boolean;
  // Focus is owned by FloatingSearch so it can switch the mobile layout to a full-screen search on focus.
  focused: boolean;
  setFocused: (v: boolean) => void;
}) {
  const {
    map,
    routeMap,
    shapeDetails,
    ensureRouteShapes,
    shapesMap,
    tripShapeMap,
    mainShapeIds,
    shapelessTripIds,
  } = React.useContext(MapContext);
  // Passed to buildVehicleIndex so the index is rebuilt against the new instant when the picker freezes
  // or clears. Null means live, which is what the app clock reads anyway.
  const frozenAt = useFrozenAt();
  const { setSelected } = React.useContext(SelectedContext);
  // Shapes with a live vehicle right now — drives each route/variant status dot (see variantStatus).
  const liveShapeIds = React.useContext(LiveShapesContext);
  const trackerShapeIds = React.useContext(TrackerShapesContext);
  // Trams the sweep placed rather than the feed — their dot says running, not live (see liveStatus).
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const layoverIds = React.useContext(LayoverVehiclesContext);
  // Live vehicle positions — refreshed every poll; the vehicle index below is rebuilt from it.
  const vehicleMap = React.useContext(VehicleContext);

  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<Category>("route");
  const [active, setActive] = React.useState(-1); // highlighted row (keyboard or hover)
  // What set the current highlight: a hover clears when the pointer leaves the row, but keyboard nav
  // persists (so a highlight the mouse isn't on only stays if the keyboard put it there).
  const activeSource = React.useRef<"mouse" | "keyboard">("keyboard");
  // The last pointer position we acted on. Content scrolling under a STATIONARY cursor (keyboard nav's
  // scrollIntoView, or a wheel) fires mouseover/enter/leave on the rows that slide under the pointer at the
  // SAME coordinates — which would otherwise hijack the keyboard highlight. So a hover only counts when the
  // pointer actually MOVED (coords differ from the last one we acted on); a same-spot event is a scroll.
  const lastPointer = React.useRef<{ x: number; y: number } | null>(null);
  const pointerMoved = (e: React.MouseEvent) =>
    !lastPointer.current ||
    lastPointer.current.x !== e.clientX ||
    lastPointer.current.y !== e.clientY;
  // Move the highlight to the hovered row — only on real pointer movement (see pointerMoved).
  const hoverRow = (i: number, e: React.MouseEvent) => {
    if (!pointerMoved(e)) return;
    lastPointer.current = { x: e.clientX, y: e.clientY };
    activeSource.current = "mouse";
    setActive(i);
  };
  // Pointer left a row — drop the highlight if the pointer was driving it (a keyboard highlight stays),
  // and only on a real move (a scroll-induced leave at the same spot is ignored).
  const leaveRow = (e: React.MouseEvent) => {
    if (!pointerMoved(e)) return;
    if (activeSource.current === "mouse") setActive(-1);
  };
  const inputRef = React.useRef<HTMLInputElement>(null);
  // Stable ids for the combobox/tree ARIA wiring: the popup (aria-controls) and each row (the input's
  // aria-activedescendant points at the highlighted row's id — a "virtual focus" while focus stays here).
  const baseId = React.useId();
  const listId = `${baseId}-list`;
  const optId = (i: number) => `${baseId}-opt-${i}`;
  // The highlighted row's <li>, scrolled into view as arrow-key nav moves past the dropdown's max-h.
  // Only for keyboard nav — a hover shouldn't yank a partially-visible row into view under the cursor.
  const activeRef = React.useRef<HTMLLIElement>(null);
  React.useEffect(() => {
    if (active >= 0 && activeSource.current === "keyboard")
      activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  // Per-query manual expand/collapse of parents (route / station): the keys the user flipped from their
  // auto default (see `expanded` below), tagged with the query they were made for so they reset when the
  // query changes and the auto behaviour takes over again.
  const [expandOverride, setExpandOverride] = React.useState<{
    keys: Set<string>;
    q: string;
  }>({ q: "", keys: new Set() });

  // Ticked every 30s so the status dots' "running now / upcoming" advances (matches Filters).
  const now = useNow(30_000);

  // Routes, rail stations and stops come from the server now. They used to be indexed here from "the
  // already-loaded base data", which stopped being an answer once that data went lazy: shape detail
  // is fetched per selection, so a route's variants are not around to index, and the stop map only
  // covers the modes switched on. See /api/search — it holds the whole network and matches it with
  // the same term and scoring rules this file still uses for vehicles.
  //
  // Scoped to the chosen category, which costs nothing to do: the results list never interleaves the
  // groups anyway, so a route search has no reason to carry 28,884 stops past it.
  const searchKind: SearchKind | null =
    category === "vehicle" ? null : category;
  // The live vehicles — a separate, cheap index rebuilt whenever the poll refreshes vehicleMap.
  // What the sweep knows about each running tram: its route icon, running variant and destination.
  //
  // Read (not driven) here: a swept tram only reaches the live-vehicle index because the MAP is already
  // sweeping, so this subscribes for re-renders without starting one of its own. Polling is requested
  // separately, below, for the case the map can't cover — a tram searched while the tram mode is off,
  // which produces a fleet dummy and no live vehicle at all.
  //
  // Keyed by fleet number, which is exactly what GTFS-R uses as a tram's vehicle id, so one map serves
  // the live index, the fleet dummies and the row renderer alike.
  const liveTramsForIndex = useLiveTrams(false);
  // What the sweep (and, for a tram GTFS-R is already placing, its last sighting) says each tram is
  // running — resolved by the shared rules in tramRunIdentity, so a row cannot describe a tram
  // differently from the panel it opens. `placed` is true here because every entry in this map is
  // consumed by a LIVE vehicle row: the feed has the tram, and remembered only fills in the variant and
  // destination a trip cannot state. The fleet-dummy map below passes no `placed`, so a tram nothing is
  // placing gets no route from an hour-old sighting.
  const tramRuns = React.useMemo(() => {
    const out = new Map<
      string,
      {
        destination: string;
        routeId: string | null;
        routeNo: string;
        suffix: string;
      }
    >();
    const ids = new Set([
      ...liveTramsForIndex.byFleet.keys(),
      ...liveTramsForIndex.remembered.keys(),
    ]);
    for (const fleetNumber of ids) {
      const run = tramRunIdentity(fleetNumber, liveTramsForIndex, {
        placed: true,
        routeMap,
        shapeDetails,
      });
      if (!run) continue;
      out.set(fleetNumber, {
        destination: run.destination,
        suffix: run.suffix,
        routeNo: run.routeNo,
        // The GTFS route behind that number, so a row whose FEED route disagrees can be rebuilt as the
        // route TramTracker says the tram is running, the way the map marker is.
        routeId:
          liveTramsForIndex.byFleet.get(fleetNumber)?.routeId ??
          liveTramsForIndex.remembered.get(fleetNumber)?.routeId ??
          null,
      });
    }
    return out;
  }, [liveTramsForIndex, routeMap, shapeDetails]);

  // The same answer resolved to a GTFS route, for the FLEET-dummy row — a tram that reaches the list
  // without a live vehicle behind it (tram mode off, or GTFS-R simply not reporting it). No `placed`, so
  // this is the sweep or nothing: a tram TramTracker has stopped describing reads N/A here and in the
  // panel, rather than carrying a route it was last seen on hours ago.
  const liveFleet = React.useMemo(() => {
    const out = new Map<
      string,
      {
        destination: string;
        route: Route | undefined;
        /** Set when the identity came from a run the tram has finished — the row shows the age instead
         *  of a destination, and nothing anywhere places the tram. */
        staleSince: string | null;
        suffix: string;
      }
    >();
    if (!routeMap) return out;
    const tramRoutesByCode = new Map<string, Route>();
    for (const route of routeMap.values())
      if (route.type === RouteType.Tram) {
        const code = getRouteCode(route);
        if (code) tramRoutesByCode.set(code, route);
      }
    // Both maps: a tram the sweep placed, and one TramTracker names but won't place (an empty or stale
    // run). The resolver tells them apart, so this doesn't have to.
    const ids = new Set([
      ...liveTramsForIndex.byFleet.keys(),
      ...liveTramsForIndex.unplaced.keys(),
    ]);
    for (const fleetNumber of ids) {
      const run = tramRunIdentity(fleetNumber, liveTramsForIndex, {
        routeMap,
        shapeDetails,
      });
      if (!run) continue;
      out.set(fleetNumber, {
        route: tramRoutesByCode.get(run.routeNo),
        suffix: run.suffix,
        destination: run.destination,
        staleSince: run.staleSince,
      });
    }
    return out;
  }, [liveTramsForIndex, routeMap, shapeDetails]);

  const vehicleIndex = React.useMemo(
    () =>
      buildVehicleIndex({
        vehicleMap,
        routeMap,
        shapeDetails,
        tripShapeMap,
        mainShapeIds,
        shapelessTripIds,
        tramRuns,
        approximateIds,
        layoverIds,
        at: frozenAt,
      }),
    [
      vehicleMap,
      routeMap,
      shapeDetails,
      tripShapeMap,
      mainShapeIds,
      shapelessTripIds,
      tramRuns,
      approximateIds,
      layoverIds,
      frozenAt,
    ],
  );
  // Every fleet id/core currently live, so a typed number that IS live shows its (richer) live result and
  // we skip the "dummy" fallback for it. Keyed BY MODE (liveFleetKey): a bare number means a different
  // vehicle in each one, so an unscoped set let a live metro car suppress the tram sharing its digits.
  const liveFleetIds = React.useMemo(() => {
    const s = new Set<string>();
    for (const e of vehicleIndex) {
      if (e.result.kind !== "vehicle") continue;
      const { type } = e.result.route;
      for (const { t, k } of e.terms)
        if (k === "vehicleId" || k === "vehicleIdNum")
          s.add(liveFleetKey(type, t));
    }
    return s;
  }, [vehicleIndex]);
  // Defer the scan so fast typing never blocks the input from painting.
  const deferredQuery = React.useDeferredValue(query);
  // "Dummy" vehicles matching the query (built from fleet.ts, not live) — a typed number, or every roster
  // vehicle of a searched class. Query-dependent, so recomputed per keystroke and scanned alongside the
  // static + live indexes; live ids are excluded (their live result is richer).
  const dummyEntries = React.useMemo(
    () => dummyFleetEntries(deferredQuery, liveFleetIds),
    [deferredQuery, liveFleetIds],
  );
  // The server's answer for the route/stop categories (nothing for vehicles — see searchKind).
  const { hits, loading } = useSearchHits(deferredQuery, searchKind);

  // Turn the wire hits into the rows this list renders. A route arrives as the route_ids it collapsed
  // and nothing else, because every colour, name and type is already in the route map — so the
  // header is assembled here and its variants are built from whatever shapes have been fetched for
  // it (none, until the row is opened). A stop arrives whole, because the stop map no longer holds
  // the modes that are switched off.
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
          // Which platforms are SHOWN is the same rule the station panel applies — coded ones only.
          platforms: platformStops(hit.stops).map((stop) => ({
            key: `platform:${stop.id}`,
            label: `Platform ${stop.platformCode}`,
            stop,
          })),
        });
        continue;
      }
      // The group's representative: the member whose long name most of them agree on, exactly as the
      // filter list picks it, so the two can never title the same route differently.
      const members = hit.routeIds
        .map((routeId) => routeMap?.get(routeId as Route["id"]))
        .filter((route): route is Route => !!route);
      if (members.length === 0) continue; // a route_id this client has never heard of
      const route = pickRepresentative(members, (m) => m.longName ?? "");
      const ids = new Set<string>(hit.routeIds);
      const details = new Map(
        [...shapeDetails].filter(([, detail]) => ids.has(detail.routeId)),
      );
      const long = route.longName ?? "";
      out.push({
        kind: "route",
        key: `route:${hit.routeIds.join(",")}`,
        label: getRouteCode(route) ?? "",
        matched: hit.matched,
        name: long ? getName(route.type, long) : null,
        route,
        routeIds: hit.routeIds,
        variants: routeVariantHits(route, details, shapesMap, mainShapeIds),
      });
    }
    return out;
  }, [hits, routeMap, shapeDetails, shapesMap, mainShapeIds]);

  // Vehicles are still matched here: they come from the realtime poll and the static fleet roster,
  // neither of which the server holds, and they are never ranked against a route or a stop.
  const vehicleResults = React.useMemo(
    () =>
      searchKind
        ? []
        : searchIndex([vehicleIndex, dummyEntries], deferredQuery),
    [searchKind, vehicleIndex, dummyEntries, deferredQuery],
  );
  const filtered = searchKind ? serverResults : vehicleResults;
  const q = deferredQuery.trim().toLowerCase();
  // Parents open by DEFAULT for this query: a lone parent (nothing to disambiguate — just show it), else
  // only routes matched via a child (a variant headsign, not the route's own code/name), so the matching
  // variant is visible. Everything else stays collapsed.
  const autoExpand = React.useMemo(() => {
    const parents = filtered.filter(
      (r) => r.kind === "route" || r.kind === "station",
    );
    const set = new Set<string>();
    if (parents.length === 1) {
      set.add(parents[0].key);
    } else {
      // `matched` is set exactly when the query named a DESTINATION rather than the route itself
      // (see /api/search), which is the same test routeIdentityMatch used to make here — only now
      // the side that knows every destination is the side that answers it.
      for (const r of parents)
        if (r.kind === "route" && r.matched) set.add(r.key);
    }
    return set;
  }, [filtered]);
  // Effective expanded set = the auto default, with the user's per-query manual toggles flipped in.
  const expanded = React.useMemo(() => {
    const set = new Set(autoExpand);
    if (expandOverride.q === q)
      for (const key of expandOverride.keys) {
        if (set.has(key)) set.delete(key);
        else set.add(key);
      }
    return set;
  }, [autoExpand, expandOverride, q]);
  // Toggle a parent's expansion, recorded as a manual override for the current query. Keeps the keyboard
  // highlight on the parent (its row index is unchanged — only the rows below appear/disappear).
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
  // An opened route's variants are built from its own shapes, so opening one is what asks for them —
  // the same trigger the filter list uses, and the same ensureRouteShapes, so a route opened in one
  // place is already loaded in the other. Covers the auto-opened rows too: `expanded` is the
  // effective set, not just what the user clicked.
  React.useEffect(() => {
    for (const result of filtered)
      if (result.kind === "route" && expanded.has(result.key))
        void ensureRouteShapes(result.routeIds);
  }, [filtered, expanded, ensureRouteShapes]);

  // Flatten to the render/keyboard list: a route/station expands into a header + its child rows.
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

  const open = focused && query.trim().length > 0;

  // Fit a trip's shape into view, like picking it in the filter list (the details view republishes the
  // sheet mid height first, so defer a frame — see stops focus effect / selectVariant).
  const fitTrip = React.useCallback(
    (trip: Trip) => {
      setSelected({ trip });
      // The drawn geometry if the mode is on, else the path that came with the shape detail — search
      // reaches routes whose feed was never downloaded, and a selection that doesn't move the map is
      // a selection you can't find.
      const shapes = trip.shape_id
        ? (shapesMap?.get(trip.shape_id) ??
          shapeDetails.get(trip.shape_id)?.path)
        : null;
      if (map && shapes) {
        const b = shapeBounds(shapes);
        if (b)
          requestAnimationFrame(() =>
            map.fitBounds(b, { padding: getFitPadding() }),
          );
      }
    },
    [map, shapesMap, shapeDetails, setSelected],
  );

  const selectRow = React.useCallback(
    (row: Row) => {
      if (!isSelectable(row)) return; // headers aren't selectable
      setActive(-1);
      // Keep the query text (so the user can refine); just close the dropdown. Re-opens on click/typing.
      setFocused(false);
      if (row.kind === "routeVariant") return fitTrip(row.v.trip);
      if (row.kind === "stationPlatform") {
        // A platform is a stop — the stop-focus effect flies to it.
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
        // useVehicleFollow flies to + follows the live vehicle — no explicit fit here.
        setSelected({ vehicle: row.result.vehicle });
        return;
      }
      if (row.result.kind === "fleet") {
        // A not-live fleet number — the fleet panel shows its class and (for trams) locates it via
        // TramTracker.
        setSelected({
          fleet: {
            vehicleId: row.result.vehicleId,
            routeType: row.result.routeType,
          },
        });
        return;
      }
      // The stop-focus effect (app/map/stops.tsx) flies to it — no explicit fit here. Every stop in
      // the index has a record now, TramTracker-only ones included (they are `tt:` stops).
      setSelected({ stop: row.result.stop });
    },
    [map, fitTrip, setSelected, setFocused],
  );

  const firstSelectable = React.useCallback(
    () => rows.findIndex(isSelectable),
    [rows],
  );
  // The collapsible-parent key at a row index (route header, or a station header that has platforms),
  // else null — drives ←/→ expand/collapse and Enter-toggles-a-route-header.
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
    // Arrow nav lands on EVERY row (headers included) so a parent can be reached and toggled — headers
    // just aren't "selected" on Enter (see below).
    if (e.key === "ArrowDown") {
      e.preventDefault();
      activeSource.current = "keyboard";
      setActive((a) => (a + 1 < rows.length ? a + 1 : a < 0 ? 0 : a));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      activeSource.current = "keyboard";
      setActive((a) => (a > 0 ? a - 1 : a));
    } else if (e.key === "ArrowRight") {
      // Expand the active parent (no-op elsewhere).
      const key = parentKeyAt(active);
      if (key && !expanded.has(key)) {
        e.preventDefault();
        toggleCollapse(key);
      }
    } else if (e.key === "ArrowLeft") {
      // Collapse the active parent (no-op elsewhere).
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
      // A route header has no selection of its own, so Enter toggles it; everything else selects.
      if (row.kind === "routeHeader") toggleCollapse(row.route.key);
      else selectRow(row);
    }
  };

  // One row's inner content (header or button); the <li> wrapper + ref are added by the grouping below.
  // `id` + `level` feed the combobox/tree ARIA (aria-activedescendant, aria-level).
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
      />
    );
  };
  // <li role="none"> — the treeitem role lives on the inner button so aria-activedescendant can target it.
  const rowLi = (row: Row, i: number) => (
    <li key={row.key} ref={i === active ? activeRef : undefined} role="none">
      {renderInner(row, i)}
    </li>
  );
  // Build the result list: a parent's children (variants / platforms) are wrapped in a py-1 sub-list so
  // the group is set off from its header above and the next group below — mirroring the Filters panel's
  // RouteVariants. The flat `rows` indices are preserved for keyboard nav / active highlight.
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
      // `fill` (mobile in-sheet, focused): grow to fill the sheet so the results (flex-1) expand into it.
      className={cn(
        "flex min-h-0 w-full flex-col",
        fill && "flex-1",
        className,
      )}
      // Blur closes the dropdown; a click on a row fires first (onMouseDown → preventDefault keeps focus).
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setFocused(false);
      }}
    >
      <div
        className="flex w-full shrink-0 items-center gap-2 px-4 pb-2 md:pt-2"
        ref={barRef}
      >
        {/* Category select + search box — both the light-grey ptv field colour, like the other fields. The
            category icon sits inside its field the same way the search icon sits inside the input. */}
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
            // Combobox with a tree popup: focus stays in this input; a "virtual focus" (aria-
            // activedescendant) tracks the highlighted row so ↑↓/←→/Enter drive the tree while typing
            // still lands here. See the WAI-ARIA Combobox + Tree View patterns.
            onKeyDown={onKeyDown}
            placeholder={`Search ${CATEGORY_LABELS[category].toLowerCase()}s…`}
            ref={inputRef}
            role="combobox"
            type="search"
            // truncate so a long placeholder/value ellipsises instead of overflowing when the input is
            // narrow (v4: `truncate`, not the dead standalone `text-ellipsis` — see the Marquee note).
            value={query}
          />
          {(query || fill) && (
            <button
              aria-label={query ? "Clear search" : "Close search"}
              className="shrink-0 opacity-60 hover:opacity-100"
              // preventDefault keeps focus on the input. With a query, clear it; when it's already empty
              // (only shown in the mobile full-screen mode, where `fill` is set), close the search instead.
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
          // Capped at a WHOLE number of rows, like every other list in the app (--list-row-h, and the
          // `calc(var(--list-rows) * var(--list-row-h))` placeholders in globals.css). This was `max-h-72`
          // — a flat 288px that knows nothing about the row height or the gap-1 between rows, so at 24px
          // rows + 4px gaps it came to 10.3 rows and clipped the eleventh through the middle. The mobile
          // list never showed that because it uses `flex-1` and ends wherever the sheet does.
          //
          // Ten rows, which is about where the old cap sat. `- 1` gap because n rows have n−1 between them.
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
            resultItems
          )}
        </ul>
      )}
    </div>
  );
}

// The route wrapper: a label (its name + aggregate status). Not itself selectable — "the route" is
// ambiguous between its directions/variants, so the actionable rows are the variants nested under it.
// Since a plain click would do nothing, the whole row instead toggles its variants' expand/collapse (a
// chevron mirrors the state — like the Filters panel's RouteRow).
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
}) {
  // Steps with the row's own text — same rule as the Filters RouteRow this mirrors.
  const iconSize = useRowIconSize();
  return (
    <button
      // Highlight is driven solely by `active` (keyboard or hover, whichever moved last) — NOT a CSS
      // :hover — so only ever one row is highlighted at a time.
      aria-expanded={expanded}
      // Combobox popup item: role=treeitem + id (aria-activedescendant target), tabIndex=-1 so Tab moves
      // out of the widget rather than into each row — the input keeps focus. aria-selected mirrors the
      // virtual-focus highlight; aria-expanded exposes the collapsible variants.
      aria-level={1}
      aria-selected={active}
      className={`group flex min-h-(--list-row-h) w-full cursor-pointer items-center gap-1 rounded px-2 pl-3 text-left text-sm font-semibold compact:text-xs ${active ? "bg-hover" : ""}`}
      id={id}
      // onMouseDown (not onClick) + preventDefault so toggling doesn't blur the input and close the list.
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
      {/* w-10 rather than w-9 once the badge steps up: an lg badge is 38.5px, so the narrower slot would
          have it overflowing into the 4px gap before the headsign. */}
      <span className="flex w-10 shrink-0 justify-center compact:w-9">
        {/* The parent shows the route's main icon (no variant suffix) with its night-route marker if any,
            like the Filters RouteRow; the per-variant suffix is shown on the variant rows below. */}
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
  now,
  liveFleet,
}: {
  active: boolean;
  // Set only for a collapsible parent (a station header with platforms): renders a chevron that
  // expands/collapses its children without triggering the row's own select.
  expanded?: boolean;
  id: string;
  level: number;
  // Running trams by fleet number, so a not-in-GTFS-R tram row can show its route and destination
  // without being clicked. Empty until the first sweep lands.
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
}) {
  // Child rows are indented (pl-8) under their parent header — route variants under a route, platform rows
  // under a station — mirroring the Filters panel's route→variant indent (RouteVariants' pl-8). Top-level
  // rows (stops, vehicles) keep the standard inset so their icons line up with each other.
  const nested = row.kind === "routeVariant" || row.kind === "stationPlatform";
  // Steps with the row's own text: 14px text keeps the lg badge, 12px keeps md. Every kind below shares
  // it, so a route, a station code and a vehicle stay the same size as each other in a mixed list.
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
          now,
        )}
      />
    );
  } else if (row.kind === "stationHeader") {
    // Station route-badge: its code (e.g. "MCE") in the metro colour with white text.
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
    // A tram from the TramTracker sweep has no trip, so the index can't derive its headsign or variant.
    // Its headboard states both — prefer that over the trip-derived values, which are respectively empty
    // and a guess. Only consulted when the trip didn't supply one, so a real GTFS-R vehicle is untouched.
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
    // A live vehicle whose trip carries no headsign shows "N/A" (like a not-live dummy).
    primary = row.result.primary || live?.destination || "N/A";
    secondary = row.result.secondary;
    // LIVE when on a scheduled variant, UNSCHEDULED (amber) for an off-schedule run — matches the filter.
    dot = <StatusDot status={row.result.status} />;
  } else if (row.result.kind === "fleet") {
    // A "dummy" vehicle: not in GTFS-R. For a TRAM the sweep usually still has it, so show the route it's
    // running and where it's headed — the same shape as a live vehicle row. Otherwise fall back to the
    // bare fleet identity: no route (RouteIcon shows its N/A badge in the mode colour) and an N/A primary.
    const live = liveFleet.get(row.result.vehicleId);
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
    // No GTFS stop → one of the stops TramTracker alone serves. Its mode is
    // not in doubt — TramTracker only knows trams — so name the feed rather than let StopIcon fall back
    // to the unknown red.
    icon = stop ? (
      <StopIcon className="size-5 compact:size-4" stop={stop} />
    ) : (
      <StopIcon className="size-5 compact:size-4" feed={Feed.Tram} />
    );
    // The name the MAP is showing: TramTracker's normally, the feed's in debug mode. The index's own
    // label is the feed's (it is built once, and debug is a live toggle), so the row resolves it here.
    primary = stop ? stopDisplayName(stop) : row.result.label;
    secondary = row.result.sub;
  }

  return (
    <button
      // Single-line rows are one list row tall (--list-row-h) + py-1/compact:py-0.5, matching every list row.
      // A row with a subtext stacks primary + secondary and is sized independently — 48px mobile / 40px
      // desktop isn't a whole multiple of the row height, so it keeps its own min-h-12/compact:min-h-10.
      // Child rows indent under their parent header (pl-8).
      // Highlight is driven solely by `active` (keyboard or hover, whichever moved last) — NOT a CSS
      // :hover — so only ever one row is highlighted at a time.
      aria-expanded={expanded}
      // Combobox popup item — see RouteHeaderRow. aria-expanded is set only for a collapsible parent (a
      // station header with platforms); it's undefined (unrendered) for leaf rows.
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
          // A nested toggle inside the selectable station row: stopPropagation so tapping the chevron
          // expands/collapses instead of selecting the station. onMouseDown (like the row) fires before
          // the input's blur closes the list.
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
