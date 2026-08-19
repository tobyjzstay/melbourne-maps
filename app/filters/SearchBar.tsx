import { Feed } from "@/types/feed";
import { RouteType, Trip } from "@/types/gtfs";
import { Search, X } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Select } from "../components/Select";
import { Status, StatusDot } from "../components/StatusDot";
import { shapeBounds } from "../lib/geo";
import { MODES } from "../lib/modes";
import { stationCode } from "../lib/rail-stations";
import { isRailReplacementStop } from "../lib/stop-name";
import {
  LiveShapesContext,
  MapContext,
  SelectedContext,
  VehicleContext,
} from "../maps";
import { RouteIcon } from "../route-icon";
import { SheetContext } from "../SheetContext";
import { StopIcon } from "../stop-icon";
import { getFitPadding } from "../useLayoutMode";
import {
  buildSearchIndex,
  buildVehicleIndex,
  dummyFleetEntries,
  PlatformHit,
  RouteVariantHit,
  searchIndex,
  SearchResult,
} from "./search";
import { routeStatus, variantStatus } from "./status";

type RouteResult = Extract<SearchResult, { kind: "route" }>;
type StationResult = Extract<SearchResult, { kind: "station" }>;

// A flat render/keyboard row. A route or station expands into a header row plus one nested row per child
// (variant / platform), so it's the searchable unit and its parts sit beneath it.
type SingleResult = Extract<SearchResult, { kind: "stop" | "vehicle" | "fleet" }>;
type Row =
  | { key: string; kind: "stop" | "vehicle" | "fleet"; result: SingleResult }
  | { key: string; kind: "stationHeader"; station: StationResult }
  | {
      key: string;
      kind: "stationPlatform";
      station: StationResult;
      platform: PlatformHit;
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
type Category = "route" | "stop" | "vehicle";
const CATEGORY_KINDS: Record<Category, SearchResult["kind"][]> = {
  route: ["route"],
  stop: ["stop", "station"],
  vehicle: ["vehicle", "fleet"],
};
const CATEGORY_LABELS: Record<Category, string> = {
  route: "Route",
  stop: "Stop",
  vehicle: "Vehicle",
};

// The search input under the app title (see FilterHeader), with a results dropdown over stops, rail
// stations and routes — all matched in-memory against the already-loaded base data (no backend). Routes are
// grouped: the route is the wrapper, its variants (destinations) nest under it. Picking any row selects +
// focuses it exactly like clicking it on the map / in the filter list.
export function SearchBar() {
  const {
    map,
    stopMap,
    routeMap,
    shapeMetaMap,
    shapesMap,
    tripShapeMap,
    patternSchedule,
    mainShapeIds,
  } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { raise } = React.useContext(SheetContext);
  // Shapes with a live vehicle right now — drives each route/variant status dot (see variantStatus).
  const liveShapeIds = React.useContext(LiveShapesContext);
  // Live vehicle positions — refreshed every poll; the vehicle index below is rebuilt from it.
  const vehicleMap = React.useContext(VehicleContext);

  const [query, setQuery] = React.useState("");
  const [category, setCategory] = React.useState<Category>("route");
  const [focused, setFocused] = React.useState(false);
  const [active, setActive] = React.useState(-1); // keyboard-highlighted row
  const inputRef = React.useRef<HTMLInputElement>(null);

  // Wall-clock ticked every 30s so the status dots' "running now / upcoming" advances (matches Filters).
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  // Built once the base data lands (stable thereafter), so a keystroke just scans it.
  const index = React.useMemo(
    () =>
      buildSearchIndex({
        stopMap,
        routeMap,
        shapeMetaMap,
        shapesMap,
        patternSchedule,
        mainShapeIds,
      }),
    [stopMap, routeMap, shapeMetaMap, shapesMap, patternSchedule, mainShapeIds],
  );
  // The live vehicles — a separate, cheap index rebuilt whenever the poll refreshes vehicleMap.
  const vehicleIndex = React.useMemo(
    () =>
      buildVehicleIndex({ vehicleMap, routeMap, shapeMetaMap, tripShapeMap }),
    [vehicleMap, routeMap, shapeMetaMap, tripShapeMap],
  );
  // Every fleet id/core currently live, so a typed number that IS live shows its (richer) live result and
  // we skip the "dummy" fallback for it.
  const liveFleetIds = React.useMemo(() => {
    const s = new Set<string>();
    for (const e of vehicleIndex)
      for (const { t, k } of e.terms)
        if (k === "vehicleId" || k === "vehicleIdNum") s.add(t);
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
  const results = React.useMemo(
    () => searchIndex([index, vehicleIndex, dummyEntries], deferredQuery),
    [index, vehicleIndex, dummyEntries, deferredQuery],
  );
  // Scope to the selected category.
  const filtered = React.useMemo(() => {
    const kinds = CATEGORY_KINDS[category];
    return results.filter((r) => kinds.includes(r.kind));
  }, [results, category]);
  // Flatten to the render/keyboard list: a route/station expands into a header + its child rows.
  const rows = React.useMemo<Row[]>(() => {
    const out: Row[] = [];
    for (const r of filtered) {
      if (r.kind === "route") {
        out.push({ key: r.key, kind: "routeHeader", route: r });
        for (const v of r.variants)
          out.push({ key: v.key, kind: "routeVariant", route: r, v });
      } else if (r.kind === "station") {
        out.push({ key: r.key, kind: "stationHeader", station: r });
        for (const platform of r.platforms)
          out.push({ key: platform.key, kind: "stationPlatform", station: r, platform });
      } else {
        out.push({ key: r.key, kind: r.kind, result: r });
      }
    }
    return out;
  }, [filtered]);

  const open = focused && query.trim().length > 0;

  // Fit a trip's shape into view, like picking it in the filter list (the details view republishes the
  // sheet mid height first, so defer a frame — see stops focus effect / selectVariant).
  const fitTrip = React.useCallback(
    (trip: Trip) => {
      setSelected({ trip });
      const shapes = trip.shape_id ? shapesMap?.get(trip.shape_id) : null;
      if (map && shapes) {
        const b = shapeBounds(shapes);
        if (b)
          requestAnimationFrame(() =>
            map.fitBounds(b, { padding: getFitPadding() }),
          );
      }
    },
    [map, shapesMap, setSelected],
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
            if (s.stop_lat != null && s.stop_lon != null)
              b.extend([s.stop_lon, s.stop_lat]);
          if (!b.isEmpty())
            requestAnimationFrame(() =>
              map.fitBounds(b, { padding: getFitPadding(), maxZoom: 17 }),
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
      // The stop-focus effect (app/stops.tsx) flies to it — no explicit fit here.
      setSelected({ stop: row.result.stop });
    },
    [map, fitTrip, setSelected],
  );

  // Keyboard nav moves only over selectable rows — headers (labels) and separators are skipped.
  const firstSelectable = React.useCallback(
    () => rows.findIndex(isSelectable),
    [rows],
  );
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (query) setQuery("");
      else inputRef.current?.blur();
      return;
    }
    if (!open || rows.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => {
        for (let i = a + 1; i < rows.length; i++)
          if (isSelectable(rows[i])) return i;
        return a < 0 ? firstSelectable() : a;
      });
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => {
        for (let i = a - 1; i >= 0; i--) if (isSelectable(rows[i])) return i;
        return a;
      });
    } else if (e.key === "Enter") {
      e.preventDefault();
      const idx = active >= 0 ? active : firstSelectable();
      if (idx >= 0) selectRow(rows[idx]);
    }
  };

  return (
    <div
      className="relative w-full"
      // Blur closes the dropdown; a click on a row fires first (onMouseDown → preventDefault keeps focus).
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node))
          setFocused(false);
      }}
    >
      <div className="flex w-full items-center gap-2 rounded bg-white/10 px-2 py-1.5 md:gap-1 md:px-1.5 md:py-1">
        {/* Category filter — narrows the results to one kind. Divider separates it from the search field. */}
        <Select
          value={category}
          onChange={(v) => {
            setCategory(v as Category);
            setActive(-1);
          }}
          options={(Object.keys(CATEGORY_LABELS) as Category[]).map((c) => ({
            value: c,
            label: CATEGORY_LABELS[c],
          }))}
          aria-label="Search category"
          className="shrink-0 border-r border-black/10 bg-transparent pr-2"
        />
        <Icon icon={Search} control className="shrink-0 opacity-60" />
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setFocused(true); // typing re-opens after a selection closed it
          }}
          onFocus={() => {
            setFocused(true);
            raise(); // mobile: expand the sheet so the dropdown has room
          }}
          onClick={() => setFocused(true)} // clicking back into it re-opens the dropdown
          onKeyDown={onKeyDown}
          placeholder={`Search ${CATEGORY_LABELS[category].toLowerCase()}s…`}
          aria-label="Search"
          className="w-full bg-transparent text-sm outline-none placeholder:text-ptv-mid-grey md:text-xs [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear search"
            // Select before the input's blur closes anything (preventDefault keeps focus on the input).
            onMouseDown={(e) => {
              e.preventDefault();
              setQuery("");
              setActive(-1);
            }}
            className="shrink-0 opacity-60 hover:opacity-100"
          >
            <Icon icon={X} control />
          </button>
        )}
      </div>

      {open && (
        <ul className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto overscroll-contain rounded-lg bg-ptv-white p-1 shadow-lg ring-1 ring-black/10">
          {rows.length === 0 ? (
            <li className="px-3 py-2 text-sm text-ptv-mid-grey">No matches</li>
          ) : (
            rows.map((row, i) =>
              row.kind === "routeHeader" ? (
                <li key={row.key}>
                  <RouteHeaderRow
                    route={row.route}
                    liveShapeIds={liveShapeIds}
                    now={now}
                  />
                </li>
              ) : (
                <li key={row.key}>
                  <RowButton
                    row={row}
                    active={i === active}
                    onMouseEnter={() => setActive(i)}
                    onSelect={() => selectRow(row)}
                    liveShapeIds={liveShapeIds}
                    now={now}
                  />
                </li>
              ),
            )
          )}
        </ul>
      )}
    </div>
  );
}

// The route wrapper: a non-interactive label (its name + aggregate status). Not selectable — "the route"
// is ambiguous between its directions/variants — so the actionable rows are the variants nested under it.
function RouteHeaderRow({
  route,
  liveShapeIds,
  now,
}: {
  route: RouteResult;
  liveShapeIds: Set<string>;
  now: number;
}) {
  return (
    <div className="group flex min-h-8 md:min-h-7 w-full cursor-default items-center gap-1 rounded px-2 pl-3 text-left text-sm font-semibold md:text-xs">
      <span className="flex w-9 shrink-0 justify-center">
        <RouteIcon route={route.route} size="md" />
      </span>
      <Marquee className="w-0 flex-1">{route.name ?? route.label}</Marquee>
      <span className="flex shrink-0 items-center">
        <StatusDot
          status={routeStatus(
            route.variants.map((v) => v.variant),
            liveShapeIds,
            now,
          )}
        />
      </span>
    </div>
  );
}

function RowButton({
  row,
  active,
  onMouseEnter,
  onSelect,
  liveShapeIds,
  now,
}: {
  row: Exclude<Row, { kind: "routeHeader" | "separator" }>;
  active: boolean;
  onMouseEnter: () => void;
  onSelect: () => void;
  liveShapeIds: Set<string>;
  now: number;
}) {
  // Child rows are indented (pl-8) under their parent header — route variants under a route, platform rows
  // under a station — mirroring the Filters panel's route→variant indent (RouteVariants' pl-8). Top-level
  // rows (stops, vehicles) keep the standard inset so their icons line up with each other.
  const nested = row.kind === "routeVariant" || row.kind === "stationPlatform";
  let icon: React.ReactNode;
  let primary: string;
  let secondary: string | null = null;
  let dot: React.ReactNode = null;

  if (row.kind === "routeVariant") {
    icon = (
      <RouteIcon route={row.route.route} size="md" suffix={row.v.suffix} />
    );
    primary = row.v.headsign;
    secondary = row.v.direction;
    dot = (
      <StatusDot status={variantStatus(row.v.variant, liveShapeIds, now)} />
    );
  } else if (row.kind === "stationHeader") {
    // Station route-badge: its code (e.g. "MCE") in the metro colour with white text.
    icon = (
      <RouteIcon
        routeType={RouteType.UrbanRail}
        code={stationCode(row.station.station.id)}
        size="md"
      />
    );
    primary = row.station.label;
  } else if (row.kind === "stationPlatform") {
    const pf = row.platform.stop;
    const feed = MODES.find((m) => pf.modes?.includes(m.feed))?.feed ?? Feed.Train;
    icon = <StopIcon feed={feed} className="size-5" />;
    primary = row.platform.label;
  } else if (row.result.kind === "vehicle") {
    icon = <RouteIcon route={row.result.route} size="md" />;
    primary = row.result.primary;
    secondary = row.result.secondary;
    dot = <StatusDot status={Status.LIVE} />; // it's off the live feed
  } else if (row.result.kind === "fleet") {
    // A not-live "dummy" vehicle — rendered like a live vehicle, but with no route (RouteIcon shows its N/A
    // badge in the mode colour) and no live headsign (→ N/A primary); the fleet identity is the secondary.
    icon = <RouteIcon size="md" routeType={row.result.routeType} />;
    primary = row.result.primary || "N/A";
    secondary = row.result.secondary;
  } else {
    const { stop } = row.result;
    const feed = MODES.find((m) => stop.modes?.includes(m.feed))?.feed;
    icon = (
      <StopIcon
        feed={feed}
        railReplacement={isRailReplacementStop(stop.stop_name)}
        className="size-5"
      />
    );
    primary = row.result.label;
    secondary = row.result.sub;
  }

  return (
    <button
      type="button"
      // Select before the input's blur closes the list.
      onMouseDown={(e) => {
        e.preventDefault();
        onSelect();
      }}
      onMouseEnter={onMouseEnter}
      // Info-panel-style rows, all content-driven with a min-height floor: a single-line row floors at
      // min-h-7 (28px, matching the list rows across the app); a row with a subtext stacks primary +
      // secondary and floors at min-h-10 (40px). Child rows indent under their parent header (pl-8).
      className={`group flex w-full items-center gap-1 rounded px-2 py-1 text-left text-sm font-semibold hover:bg-hover md:text-xs ${
        secondary ? "min-h-10" : "min-h-8 md:min-h-7"
      } ${nested ? "pl-8" : "pl-3"} ${active ? "bg-hover" : ""}`}
    >
      <span className="flex w-9 shrink-0 justify-center">{icon}</span>
      {secondary ? (
        <span className="flex min-w-0 flex-1 flex-col justify-center leading-tight">
          <Marquee className="block w-full">{primary}</Marquee>
          <Marquee className="block w-full text-xs font-normal text-ptv-mid-grey">
            {secondary}
          </Marquee>
        </span>
      ) : (
        <Marquee className="w-0 flex-1">{primary}</Marquee>
      )}
      {dot && <span className="flex shrink-0 items-center">{dot}</span>}
    </button>
  );
}
