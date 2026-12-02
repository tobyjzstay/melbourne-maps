import type { Route } from "@/types/route";
import { StopDeparture } from "@/types/departures";
import { Accessibility, Loader2 } from "lucide-react";
import React from "react";
import { Badge } from "../components/Badge";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { Separator } from "../components/Separator";
import { StatusDot } from "../components/StatusDot";
import { Tabs } from "../components/Tabs";
import { VEHICLES } from "../constants";
import { getName } from "../filters/format";
import { getFleet } from "../lib/fleet";
import { vehicleEvidence } from "../lib/live-evidence";
import { ghostKey } from "../hooks/useVehicles";
import { statusOf } from "../lib/status";
import { isMainShape, variantSuffix } from "../lib/variants";
import {
  ApproximateVehiclesContext,
  GhostVehiclesContext,
  LayoverVehiclesContext,
  ObservedVehiclesContext,
  PredictedVehiclesContext,
  VehicleContext,
} from "../map/maps";
import { RouteIcon, useRowIconSize } from "../components/RouteIcon";
import { useNow } from "../hooks/useClock";
import { useLayoutMode } from "../hooks/useLayoutMode";
import type { ShapeDetail } from "@/types/shape";
import { useStationDepartures, useStopDepartures } from "./hooks";
import { StopTimes } from "./StopTimes";
import { useResizableSecondary } from "./useResizableSecondary";
import { useSelectDeparture } from "./useSelectDeparture";

export function DepartureRow({
  d,
  routeMap,
  shapeDetails,
  mainShapeIds,
  tripVehicleId,
  onSelect,
  passed,
  rowRef,
  statusDot,
  platformMode,
  hideAccessibility,
  now,
}: {
  d: StopDeparture;
  // On a vehicle's own service list every row is that vehicle, so the glyph would repeat the panel's info chip
  // once per row. Route and stop lists keep it: their rows are different vehicles.
  hideAccessibility?: boolean;
  mainShapeIds: Set<string> | null | undefined;
  now?: number;
  onSelect: (d: StopDeparture) => void;
  // Already departed (Services trip list): greyed. rowRef targets the next row for auto-scroll.
  passed?: boolean;
  // "station" → always show (platform varies per row). "single" → only when the service moved platform.
  // Undefined (the Services section) → never: platform is a departures-board concept.
  platformMode?: "station" | "single";
  routeMap: Map<string, Route> | null | undefined;
  rowRef?: React.Ref<HTMLLIElement>;
  shapeDetails: Map<string, ShapeDetail> | null | undefined;
  // The status dot before the time, the same rules on every list: LIVE when a real-time position matches this
  // trip (exactly the vehicle a click pins), SCHEDULED when the journey is ongoing (now within [origin,
  // origin + duration]) with no live position, else none. `now` (ms, ticked by the parent) drives "ongoing".
  statusDot?: boolean;
  // So a row resolves the vehicle a click would open (arrivals are PTV terminus rows with no vehicleRef, but
  // often match a live vehicle by trip).
  tripVehicleId: Map<string, string> | null | undefined;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  // Sweep-placed trams: really running, but interpolated between stops, never reported.
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const layoverIds = React.useContext(LayoverVehiclesContext);
  const predictedIds = React.useContext(PredictedVehiclesContext);
  const ghostIds = React.useContext(GhostVehiclesContext);
  const observedIds = React.useContext(ObservedVehiclesContext);
  const route = routeMap?.get(d.routeId);
  // Steps with the row's text: 14px text keeps the lg badge, 12px md.
  const iconSize = useRowIconSize();
  const meta = d.shapeId ? shapeDetails?.get(d.shapeId) : undefined;
  // Variant suffix: the source's explicit suffix (a TramTracker RouteNo states the variant), then the server's
  // verdict on the row's shape, which the markers and filter rows use, and only then the lazily filled
  // shapeDetails, which left stop 1022's unfetched route-67 arrivals reading "67" against "67a" elsewhere.
  const isMain = d.isMain ?? isMainShape(d.shapeId, shapeDetails, mainShapeIds);
  const suffix = route
    ? (d.suffix ??
      variantSuffix(d.variantKind ?? meta?.kind, route.type, isMain))
    : "";
  const vehicleKey =
    d.vehicleRef ?? (d.vehicleNo != null ? String(d.vehicleNo) : null);
  // Accessibility from the physical vehicle's fleet class (getFleet resolves any mode from the raw id), falling
  // back to the live vehicle matched by trip, so an arrival shows what its info card would.
  const fleetId =
    vehicleKey ?? (d.tripId ? tripVehicleId?.get(d.tripId) : null);
  const accessible = !!fleetId && !!getFleet(d.routeType, fleetId)?.accessible;

  // LIVE means a click would pin a live position (mirrors onSelectDeparture): the assigned vehicle is on the
  // map (perhaps still finishing a prior run), or a positioned vehicle reports this trip. An estimate alone
  // doesn't count. `future` rows (a tram's own later runs) are excluded, as is a TramTracker-placed tram,
  // whose position is inferred: it falls through to the RUNNING ring when the timetable says it's mid-journey,
  // matching its translucent marker.
  const tripVehicle = d.tripId != null ? tripVehicleId?.get(d.tripId) : null;
  /** The key this id is held under on the map, or null. Ghosts are keyed by trip (see ghostKey): route 30's
   *  trams don't report, so every service is a ghost, and a bare lookup left the row on its grey Scheduled dot
   *  while the filter row showed Running. Also checks `tripVehicle` against the map, whose vehicle may have
   *  gone. */
  const onMap = (id: string | null | undefined) =>
    id == null
      ? null
      : vehicleMap?.has(id)
        ? id
        : vehicleMap?.has(ghostKey(id))
          ? ghostKey(id)
          : null;
  // The departure's own vehicle, the one running its trip, or the trip itself: the only way in for a ghost,
  // which toPosition gives no `vehicle`, so tripVehicleId (keyed off vehicle.id) skips it. Route 5's four
  // predicted trips were invisible here for that reason.
  const liveKey = onMap(vehicleKey) ?? onMap(tripVehicle) ?? onMap(d.tripId);
  // Classified as the map's dots and the search rows are, so a service row can't call a vehicle live after
  // the route row discounted its fix as stale. `future` rows lend no evidence.
  const liveVehicle = liveKey != null ? vehicleMap?.get(liveKey) : null;
  // The board's ticker, not the wall clock: reading the clock in render is impure.
  const seen =
    !d.future && liveKey != null && liveVehicle && now != null
      ? vehicleEvidence(
          {
            vehicleId: liveKey,
            tripId: liveVehicle.trip?.tripId,
            startDate: liveVehicle.trip?.startDate,
            startTime: liveVehicle.trip?.startTime,
            timestampSec:
              liveVehicle.timestamp != null
                ? Number(liveVehicle.timestamp)
                : null,
            sweptLive: approximateIds.has(liveKey),
            atLayover: layoverIds.has(liveKey),
            approximate: approximateIds.has(liveKey),
            // approximateIds holds both timetable placements and TramTracker estimates, opposite claims (see
            // vehicleEvidence). Without these a predicted position read as a sighting here but RUNNING in the filter.
            predicted: predictedIds.has(liveKey),
            ghost: ghostIds.has(liveKey),
            observed: observedIds.has(liveKey),
          },
          Math.floor(now / 1000),
          VEHICLES.staleSeconds,
        )
      : null;
  // Ongoing: the timetable says the service is mid-journey (a TramTracker estimate forecasts an arrival, it
  // doesn't prove the run began). `originScheduled` is the first stop on a Departures/Arrivals row; on a
  // Services row `scheduled` already is. `endScheduled` beats start + meta.duration, whose representative
  // duration misfires for a merged variant's longer/shorter trips. Unknown end ⇒ not ended (a board lists
  // only upcoming stops). A TramTracker row with no matched trip has neither, so no dot.
  const startMs = Date.parse(d.originScheduled ?? d.scheduled);
  const endMs = d.endScheduled
    ? Date.parse(d.endScheduled)
    : meta?.duration
      ? startMs + meta.duration * 1000
      : null;
  const started = now != null && now >= startMs;
  const ended = endMs != null && now != null && now >= endMs;
  const ongoing = started && !ended;
  // `unscheduled` is the server's verdict (is the trip's service_id in the active calendar), stronger than the
  // filter panel's "does this pattern run today".
  const dotStatus = !statusDot
    ? null
    : statusOf({
        // Spread, not field by field: naming them silently dropped `unplaced` when it was added.
        ...seen,
        scheduled: !d.unscheduled,
        runningNow: ongoing,
      });
  const select = () => onSelect(d);
  return (
    <li
      // px-2 re-insets the content to the padded header; the fill spans the bled (-mx-2) <ol>. One list row tall
      // (--list-row-h), as every list row.
      className={`group flex min-h-(--list-row-h) py-1 compact:py-0.5 cursor-pointer items-center gap-1 rounded px-2 hover:bg-hover focus:bg-focus ${passed ? "text-scheduled" : ""}`}
      onClick={select}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select();
        }
      }}
      ref={rowRef}
      role="button"
      tabIndex={0}
    >
      {route && <RouteIcon route={route} size={iconSize} suffix={suffix} />}
      <Marquee className="min-w-0 flex-1 font-semibold text-sm compact:text-xs">
        {/* Strips the tram " - Stop N" suffix (see getName). */}
        {(d.destination && getName(d.routeType, d.destination)) ||
          d.routeNumber}
      </Marquee>
      {accessible && !hideAccessibility && (
        <Icon icon={Accessibility} label="Accessible" />
      )}
      {(() => {
        // Departures boards only (platformMode set), never the Services trip list.
        if (!d.platform || !platformMode) return null;
        const changed =
          !!d.scheduledPlatform && d.platform !== d.scheduledPlatform;
        // A single-platform board shows it only when moved; otherwise every row repeats the board's platform.
        if (platformMode === "single" && !changed) return null;
        return (
          <Badge
            title={
              changed
                ? `Platform changed from ${d.scheduledPlatform} to ${d.platform}`
                : `Platform ${d.platform}`
            }
            variant={changed ? "alert" : "default"}
          >
            {d.platform}
          </Badge>
        );
      })()}
      <StopTimes
        // An unscheduled run has no timetable slot today, so no scheduled time: the row's is the trip's static
        // origin on the run's service day, a confident fictional departure. The stop timeline refuses those too
        // (see matchedServiceDate). The row and its live estimate still show.
        dot={
          dotStatus !== undefined ? <StatusDot status={dotStatus} /> : undefined
        }
        estimatedPtv={d.estimatedPtv}
        estimatedTt={d.estimatedTt}
        passed={passed}
        scheduled={d.unscheduled ? null : d.scheduled}
      />
    </li>
  );
}

// Shared by a single stop and a whole station: Departures (boardable here) and Arrivals (drop-off-only,
// terminating here), each heading fixed while its rows scroll.
type ViewProps = {
  activeTab?: string;
  // A last tab in the merged layouts; desktop renders it separately in the info panel.
  connections?: React.ReactNode;
  // A last tab in the merged layouts (desktop: the info panel's Hatch accordion). Controlled by the host,
  // whose Hatch banner switches to it: `activeTab` forces the tab, `onTabChange` reports every switch.
  disruptions?: React.ReactNode;
  // Keeps the departure icon's suffix consistent with the filter.
  mainShapeIds: Set<string> | null | undefined;
  onTabChange?: (tab: string) => void;
  // Station selection: a last tab in the merged layouts, its own section on desktop.
  platforms?: React.ReactNode;
  routeMap: Map<string, Route> | null | undefined;
  // Supplies each departure's variant role (meta.kind), so its icon shows the variant (e.g. tram "a"/"d").
  shapeDetails: Map<string, ShapeDetail> | null | undefined;
};

function DeparturesView({
  rows,
  loading,
  pending,
  resetKey,
  routeMap,
  shapeDetails,
  mainShapeIds,
  connections,
  platforms,
  disruptions,
  activeTab,
  onTabChange,
  stationBoard,
}: ViewProps & {
  loading: boolean;
  // A schedule-first response showing while the live board builds. Unlike `loading` there are rows, but for
  // the heading spinner both mean what's below isn't settled.
  pending?: boolean;
  // Resets a manual divider split when the selection changes.
  resetKey: string;
  rows: StopDeparture[];
  // Always show the platform (it varies per row); a single-platform board shows it only when moved.
  stationBoard?: boolean;
}) {
  // Here, not in the host panel, so per-poll vehicle updates re-render just this board and keep the
  // memoised info panel off the poll path.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();
  const busy = loading || !!pending;

  /** The server answers schedule-first (`pending: true` while it builds the live board) and the client
   *  re-polls 2s later, so a cold stop went spinner → "No upcoming services" → the list. Arrived rows still
   *  show while pending; this only governs the empty case, which a provisional answer can't speak for. */
  const unsettled = loading || (!!pending && rows.length === 0);
  const departures = rows.filter((d) => !d.dropOffOnly);
  const arrivals = rows.filter((d) => d.dropOffOnly);

  // Departures (primary) fills; Arrivals (secondary) is capped but grows into space Departures doesn't
  // need, until the user drags the divider. See useResizableSecondary.
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const departuresRef = React.useRef<HTMLDivElement>(null);
  const arrivalsRef = React.useRef<HTMLDivElement>(null);
  const {
    primaryStyle: departuresStyle,
    secondaryStyle: arrivalsStyle,
    dividerProps: arrivalsDividerProps,
    canResize: arrivalsResizable,
  } = useResizableSecondary(
    bodyRef,
    departuresRef,
    arrivalsRef,
    `${departures.length}:${arrivals.length}`,
    resetKey,
  );

  // Back to the top when the selection changes: the scroll containers persist across the swap (same node,
  // new rows). A layout effect, so the old offset never flashes.
  React.useLayoutEffect(() => {
    bodyRef.current
      ?.querySelectorAll<HTMLElement>("[data-snap-list]")
      .forEach((el) => (el.scrollTop = 0));
  }, [resetKey]);

  // Ticked, for the SCHEDULED (ongoing) dot, as in the Services board.
  const now = useNow(30_000);

  // The merged layouts (tablet, mobile sheet) swap the draggable split for tabs. Width, not the `compact`
  // density switch: only the desktop layout has room to stack Departures over Arrivals, touch or not.
  const narrow = useLayoutMode() !== "desktop";
  // Controlled when the host passes `activeTab`, else internal. `setTab` updates the fallback and reports via
  // onTabChange either way, so the host can clear its Hatch selection.
  const [tabInternal, setTabInternal] = React.useState<string>("departures");
  const tab = activeTab ?? tabInternal;
  const setTab = (next: string) => {
    setTabInternal(next);
    onTabChange?.(next);
  };
  const sections: {
    key: string;
    label: string;
    node?: React.ReactNode;
    rows?: StopDeparture[];
  }[] = [];
  if (departures.length > 0)
    sections.push({ key: "departures", label: "Departures", rows: departures });
  if (arrivals.length > 0)
    sections.push({ key: "arrivals", label: "Arrivals", rows: arrivals });
  if (connections)
    sections.push({
      key: "connections",
      label: "Connections",
      node: connections,
    });
  if (platforms)
    sections.push({ key: "platforms", label: "Platforms", node: platforms });
  if (disruptions)
    sections.push({
      key: "disruptions",
      label: "Disruptions",
      node: disruptions,
    });
  const active = sections.find((s) => s.key === tab) ?? sections[0];
  const narrowTabs = narrow && sections.length > 1;

  const row = (d: StopDeparture, i: number) => (
    <DepartureRow
      d={d}
      key={`${d.tripId}-${i}`}
      mainShapeIds={mainShapeIds}
      now={now}
      onSelect={onSelectDeparture}
      platformMode={stationBoard ? "station" : "single"}
      routeMap={routeMap}
      shapeDetails={shapeDetails}
      statusDot
      tripVehicleId={tripVehicleId}
    />
  );

  return (
    // data-snap="sections": the merged sheet's mid snap measures from here, below any Hatch banner, so a full
    // 5 rows show at mid.
    <div
      className="flex min-h-0 flex-1 flex-col gap-2"
      data-snap="sections"
      ref={bodyRef}
    >
      {unsettled ? (
        <div className="flex list-placeholder items-center justify-center">
          <Loader2 className="animate-spin" />
        </div>
      ) : sections.length === 0 ? (
        <div className="flex list-placeholder items-center justify-center text-subheading text-base compact:text-sm">
          No upcoming services
        </div>
      ) : narrow && active ? (
        <>
          {narrowTabs ? (
            <Tabs
              loading={busy}
              onChange={setTab}
              tabs={sections.map((s) => ({ key: s.key, label: s.label }))}
              value={active.key}
            />
          ) : (
            <Heading loading={busy}>{active.label}</Heading>
          )}
          {active.rows ? (
            <ol
              className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
              data-snap-list
              // 8px trailing space on the merged tabs, matching StopTimeline / ServicesBoard. The desktop split gets
              // none.
              style={{ paddingBottom: "8px" }}
            >
              {active.rows.map(row)}
            </ol>
          ) : (
            active.node
          )}
        </>
      ) : (
        <>
          {/* Each board renders only when it has services. Departures fills and scrolls; Arrivals sizes to its
              content, capped at h-40 unless Departures is short. */}
          {departures.length > 0 && (
            <Section
              className="min-h-0 flex-1"
              ref={departuresRef}
              style={departuresStyle}
            >
              <Heading loading={busy}>Departures</Heading>
              {/* -mx-2 bleeds the list past the container p-2 so rows fill full-width. */}
              <ol
                className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
                data-snap-list
              >
                {departures.map(row)}
              </ol>
            </Section>
          )}
          {/* A draggable divider only when there's overflow to redistribute. */}
          {departures.length > 0 &&
            arrivals.length > 0 &&
            arrivalsResizable && (
              <Separator onPointerDown={arrivalsDividerProps.onPointerDown} />
            )}
          {arrivals.length > 0 && (
            // With no Departures above, Arrivals fills the panel itself.
            <Section
              className={
                departures.length > 0 ? "min-h-0 shrink-0" : "min-h-0 flex-1"
              }
              ref={arrivalsRef}
              style={departures.length > 0 ? arrivalsStyle : undefined}
            >
              <Heading loading={busy}>Arrivals</Heading>
              <ol
                className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
                data-snap-list
              >
                {arrivals.map(row)}
              </ol>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

// A bare stop selection's board.
export const DeparturesBoard = React.memo(function DeparturesBoard({
  stopId,
  stopNo,
  ...view
}: ViewProps & { stopId: string; stopNo?: number }) {
  const { data, loading } = useStopDepartures(stopId, stopNo);
  return (
    <DeparturesView
      loading={loading}
      pending={data?.pending}
      resetKey={stopNo ? `no:${stopNo}` : stopId}
      rows={data?.departures ?? []}
      {...view}
    />
  );
});

// All platforms of a rail station, merged.
export const StationDeparturesBoard = React.memo(
  function StationDeparturesBoard({
    stopIds,
    ...view
  }: ViewProps & { stopIds: string[] }) {
    const { data, loading } = useStationDepartures(stopIds);
    return (
      <DeparturesView
        loading={loading}
        pending={data?.pending}
        resetKey={stopIds.join(",")}
        rows={data?.departures ?? []}
        stationBoard
        {...view}
      />
    );
  },
);
