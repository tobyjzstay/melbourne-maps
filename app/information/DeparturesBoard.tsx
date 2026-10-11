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
  // Suppress the accessibility glyph. Every row on a VEHICLE's own service list is that same vehicle, so
  // the glyph just repeats the accessibility already stated in the panel's info chip, once per row.
  // A route or stop list still shows it — there the rows are different vehicles.
  hideAccessibility?: boolean;
  mainShapeIds: Set<string> | null | undefined;
  now?: number;
  onSelect: (d: StopDeparture) => void;
  // Already-departed row (Services trip list): greyed. rowRef targets the "next" row for auto-scroll.
  passed?: boolean;
  // Platform badge context. "station" → always show (platform varies per row). "single" → show only when
  // the service moved platform (else redundant with the board you're on). Undefined (e.g. the Services
  // section) → never show; platform is a departures-board concept, not a trip-list one.
  platformMode?: "station" | "single";
  routeMap: Map<string, Route> | null | undefined;
  rowRef?: React.Ref<HTMLLIElement>;
  shapeDetails: Map<string, ShapeDetail> | null | undefined;
  // Show the status dot before the time (Services / Departures / Arrivals — same rules everywhere):
  //   LIVE      — a real-time vehicle POSITION matches this trip: exactly the vehicle a click pins
  //               (the assigned vehicle if it's on the live map, even mid a different trip it hasn't
  //               finished, else a positioned vehicle currently reporting this trip).
  //   SCHEDULED — the journey is ongoing (now within [origin, origin+duration]) but no live position.
  //   none      — otherwise (not started yet, or already completed).
  // `now` (ms, ticked by the parent) drives the ongoing check.
  statusDot?: boolean;
  // Live vehicle id per GTFS trip_id — lets a row resolve the same vehicle a click would open
  // (arrivals are PTV terminus rows with no vehicleRef, but often match a live vehicle by trip).
  tripVehicleId: Map<string, string> | null | undefined;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  // Trams the sweep placed rather than the feed: really running, but their position is interpolated
  // between the stop they left and the one they're predicted at, never reported. See below.
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const layoverIds = React.useContext(LayoverVehiclesContext);
  const predictedIds = React.useContext(PredictedVehiclesContext);
  const ghostIds = React.useContext(GhostVehiclesContext);
  const observedIds = React.useContext(ObservedVehiclesContext);
  const route = routeMap?.get(d.routeId);
  // Steps with the row's own text: 14px text keeps the lg badge, 12px keeps md.
  const iconSize = useRowIconSize();
  const meta = d.shapeId ? shapeDetails?.get(d.shapeId) : undefined;
  // Variant suffix (e.g. tram "a"/"d"): the source's explicit suffix first (a TramTracker RouteNo
  // states the running variant outright), then the SERVER's verdict on the row's shape, and only then
  // the local shapeDetails lookup.
  //
  // The server's answer is the one the map markers and the filter's variant rows use. Deriving it here
  // instead meant asking `shapeDetails`, which is lazily filled — so an arrival whose shape had not
  // been fetched came back "not judged" and rendered as the bare route: stop 1022's route-67 arrivals
  // read "67" against a "67a" everywhere else, on a shape the server calls isMain: false.
  const isMain = d.isMain ?? isMainShape(d.shapeId, shapeDetails, mainShapeIds);
  const suffix = route
    ? (d.suffix ??
      variantSuffix(d.variantKind ?? meta?.kind, route.type, isMain))
    : "";
  // The vehicle key a click resolves: the row's own assigned vehicle (vehicleRef/number).
  const vehicleKey =
    d.vehicleRef ?? (d.vehicleNo != null ? String(d.vehicleNo) : null);
  // Accessibility from the physical vehicle's fleet class, for any mode — getFleet resolves
  // tram/metro/V-Line from the raw vehicle id. Falls back to the live vehicle matched by trip so a
  // clickable arrival shows the same accessibility its info card would. Same source the panel uses.
  const fleetId =
    vehicleKey ?? (d.tripId ? tripVehicleId?.get(d.tripId) : null);
  const accessible = !!fleetId && !!getFleet(d.routeType, fleetId)?.accessible;

  // LIVE = a click would pin a live vehicle position (mirrors onSelectDeparture): the assigned vehicle
  // is on the live map (any current trip — it may still be finishing a prior run before this one), OR
  // a positioned vehicle is currently reporting this trip. A mere real-time estimate does NOT count —
  // there must be a position to show.
  //
  // A row flagged `future` is excluded: it names a vehicle that IS on the map, but on another trip — a
  // tram's own later runs are listed beside its current one, and marking them live said the tram was
  // somehow already running all three.
  //
  // A TramTracker-placed tram is excluded too, on either route into this: there IS a marker to pin, but
  // its position was inferred from the next stop's prediction, not reported, so calling it live overstates
  // what we know. Such a row falls through to the RUNNING ring when the timetable says the service is
  // mid-journey — "we infer it" rather than "we can see it", the distinction the ring already draws — and
  // to no dot at all when it has no schedule to be mid-journey against. Matches the translucent marker the
  // map draws and the running ring the vehicle search rows show.
  const tripVehicle = d.tripId != null ? tripVehicleId?.get(d.tripId) : null;
  /** The key this id is actually held under on the map, or null if it is not there at all.
   *
   *  GHOSTS ARE KEYED BY TRIP, not by fleet number — `sched:<tripId>`, see ghostKey — because there is
   *  no vehicle to name them after. An id that looks absent may simply be wearing its ghost key, and
   *  route 30 is the case that shows it: nothing reports its trams, so every one of its services is a
   *  ghost and this lookup missed all of them. The row then had NO evidence at all and fell back to
   *  its timetable, showing the grey Scheduled dot while the filter row — which reads the same
   *  vehicle through the map's own keys — showed Running for the same service.
   *
   *  It also tightens `tripVehicle`, which was never checked against the map: a trip whose vehicle had
   *  gone produced a key that resolved to nothing, with the same silent fallback. */
  const onMap = (id: string | null | undefined) =>
    id == null
      ? null
      : vehicleMap?.has(id)
        ? id
        : vehicleMap?.has(ghostKey(id))
          ? ghostKey(id)
          : null;
  // The live vehicle behind this row, by either route into it: the departure's own vehicle id, or the
  // one currently running its trip.
  // The trip itself is the third way in, and the only one a GHOST answers to: toPosition gives a ghost
  // no `vehicle` at all ("nothing is reporting this trip, so there is no vehicle to name"), so
  // tripVehicleId — which keys off vehicle.id — skips every one of them. Route 5's four predicted
  // trips were invisible to this row for exactly that reason, while the filter panel, which works from
  // shape ids rather than vehicle ids, could see them.
  const liveKey = onMap(vehicleKey) ?? onMap(tripVehicle) ?? onMap(d.tripId);
  // What that vehicle is evidence of, by the same classifier the map's dots and the search rows use — so
  // a service row cannot call a vehicle live after the route row has discounted its fix as stale.
  //
  // `future` rows are a vehicle's LATER runs: it is live, but not on this trip yet, so it lends this row
  // no evidence at all and never reaches the classifier.
  const liveVehicle = liveKey != null ? vehicleMap?.get(liveKey) : null;
  // `now` is the board's own ticker, not the wall clock: reading the clock during render is impure, and
  // a row without one simply has no instant to judge a fix's age against.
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
            // approximateIds holds BOTH a timetable placement and a TramTracker estimate, and those are
            // opposite claims — see vehicleEvidence. Without these two a predicted position read as a
            // sighting here while the filter panel, which has them, called it Status.RUNNING.
            predicted: predictedIds.has(liveKey),
            ghost: ghostIds.has(liveKey),
            observed: observedIds.has(liveKey),
          },
          Math.floor(now / 1000),
          VEHICLES.staleSeconds,
        )
      : null;
  // Ongoing = the TIMETABLE says the service is mid-journey now: started (past its origin) and not yet
  // ended, i.e. now ∈ [start, end]. A real-time prediction does NOT count — a TramTracker estimate is an
  // upcoming-arrival forecast, not proof the run has begun. For a Departures/Arrivals row
  // `originScheduled` is the trip's first stop; for a Services row (no originScheduled) `scheduled`
  // already IS the trip's start. `endScheduled` is this trip's own terminus time — preferred over
  // start + meta.duration, whose representative-shape duration misfires for a merged variant's longer/
  // shorter trips (e.g. showing a still-running service as finished). Unknown end ⇒ not-yet-ended (a
  // board only lists upcoming stops, so it can't have finished). A dummy TramTracker row with no matched
  // trip has neither origin nor end, so it can't be shown mid-journey — correctly, it gets no dot.
  const startMs = Date.parse(d.originScheduled ?? d.scheduled);
  const endMs = d.endScheduled
    ? Date.parse(d.endScheduled)
    : meta?.duration
      ? startMs + meta.duration * 1000
      : null;
  const started = now != null && now >= startMs;
  const ended = endMs != null && now != null && now >= endMs;
  const ongoing = started && !ended;
  // `unscheduled` is the server's own verdict — whether this trip's service_id is in the active calendar
  // — which is a stronger answer than the variant-level "does this pattern run today" the filter panel
  // has to settle for.
  const dotStatus = !statusDot
    ? null
    : statusOf({
        // SPREAD, not field by field: naming them meant `unplaced` was silently dropped when it was
        // added, and this row showed a different dot from the filter row for the same service.
        ...seen,
        scheduled: !d.unscheduled,
        runningNow: ongoing,
      });
  const select = () => onSelect(d);
  return (
    <li
      // px-2 re-insets the content to line up with the padded header; the fill spans full-width
      // because the <ol> is bled past the container p-2 (-mx-2 there).
      // min-h-8 py-1 for a finger / compact:min-h-6 compact:py-0.5 for a mouse — same rule across every list row.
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
        {/* Parse the headsign like everywhere else — strips the tram " - Stop N" suffix (see getName). */}
        {(d.destination && getName(d.routeType, d.destination)) ||
          d.routeNumber}
      </Marquee>
      {accessible && !hideAccessibility && (
        <Icon icon={Accessibility} label="Accessible" />
      )}
      {(() => {
        // Platform badge only on departures boards (platformMode set) — never in the Services trip list.
        if (!d.platform || !platformMode) return null;
        // Platform moved on the day when the live platform differs from the scheduled one.
        const changed =
          !!d.scheduledPlatform && d.platform !== d.scheduledPlatform;
        // Station board: always show (platform varies per row). Single-platform board: only when moved —
        // otherwise every row just repeats the board's own platform.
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
        // An UNSCHEDULED run has no timetable slot today, so it has no scheduled time to print. The one
        // on the row is the trip's static origin, anchored by getTripOrigins to the service day the run
        // falls on — which for a service that isn't running at all is a confident, entirely fictional
        // departure — the stop timeline
        // already refuses to print those (see matchedServiceDate, gated on the same flag) and this is the
        // same claim in the same panel. The row still shows: there IS a vehicle out there, and its live
        // estimate, when it has one, is a real observation and prints as normal.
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

// Shared board presentation for both a single stop and a whole station: split into Departures
// (boardable here) and Arrivals (drop-off-only, terminating here). Each heading stays fixed while
// its rows scroll. Fed pre-fetched rows so the same view serves a stop or a merged station board.
type ViewProps = {
  activeTab?: string;
  // Optional "Connections" content — when present (merged layouts) it becomes the last tab; on desktop
  // it is rendered separately by the info panel and left undefined here.
  connections?: React.ReactNode;
  // Optional "Disruptions" content — a last tab in the merged layouts (desktop renders it as the info
  // panel's Hatch accordion instead). The host owns the tab selection (its Hatch banner switches to it),
  // so it's a CONTROLLED tab: `activeTab` forces the shown tab and `onTabChange` reports every switch.
  disruptions?: React.ReactNode;
  // Shared "main route" set — keeps the departure icon's suffix consistent with the filter.
  mainShapeIds: Set<string> | null | undefined;
  onTabChange?: (tab: string) => void;
  // Optional "Platforms" content (station selection) — same deal: a last tab in the merged layouts,
  // rendered as its own section on desktop.
  platforms?: React.ReactNode;
  routeMap: Map<string, Route> | null | undefined;
  // Shape metadata (shape_id → meta) — supplies each departure's variant role (meta.kind) so its icon
  // shows the route variant (e.g. tram "a"/"d").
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
  // A schedule-first response is showing while the live board builds in the background. Distinct from
  // `loading` (nothing to show yet) — there ARE rows, they're just not the final times — but for the
  // heading spinner both mean the same thing: what's below isn't settled.
  pending?: boolean;
  // Identity of the selected stop/station — resets a manual divider split when the selection changes.
  resetKey: string;
  rows: StopDeparture[];
  // A whole-station board (platform varies per row) → always show the platform; a single-platform board
  // shows it only when the service has been moved to a different platform (else it's redundant).
  stationBoard?: boolean;
}) {
  // Live-vehicle-aware selection lives here (not the host panel) so per-poll vehicle updates re-render
  // just this board, keeping the (memoised) info panel off the poll path.
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();
  // Either kind of in-flight state spins the section headings — see the `pending` note above.
  const busy = loading || !!pending;

  /** Keep the placeholder spinning until the answer is SETTLED, rather than calling an unfinished board
   *  empty.
   *
   *  `loading` covers only the first request. The server also answers schedule-first — `pending: true`
   *  with whatever it has while it builds the live board — and the client re-polls 2s later. So a cold
   *  stop whose provisional answer carries no rows yet went spinner → "No upcoming services" → the list,
   *  announcing that nothing runs here and taking it back two seconds later.
   *
   *  Rows that HAVE arrived still show immediately while pending; that is the point of schedule-first.
   *  This only governs the empty case, which is the one a provisional answer cannot speak for. */
  const unsettled = loading || (!!pending && rows.length === 0);
  const departures = rows.filter((d) => !d.dropOffOnly);
  const arrivals = rows.filter((d) => d.dropOffOnly);

  // Departures (primary) fills; Arrivals (secondary) is capped but grows past the cap into any space
  // Departures doesn't need, until the user drags the divider between them. See useResizableSecondary.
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

  // Reset every list to the top when the selection changes (switching between stops, or between a parent
  // station's platforms). The scroll containers persist across the content swap — same DOM node, new rows —
  // so a scrolled position would otherwise carry into the new stop. Layout effect so there's no flash of the
  // old offset before the reset.
  React.useLayoutEffect(() => {
    bodyRef.current
      ?.querySelectorAll<HTMLElement>("[data-snap-list]")
      .forEach((el) => (el.scrollTop = 0));
  }, [resetKey]);

  // The app clock, ticked, drives the SCHEDULED (ongoing) dot — same as the Services board.
  const now = useNow(30_000);

  // On the merged layouts (tablet + mobile sheet) swap the draggable Departures/Arrivals split for tabs,
  // plus a "Connections" tab last when the info panel supplies one.
  // WIDTH, not density — deliberately not the `compact` switch, despite what this used to be called.
  // The question here is whether there is room to stack Departures over Arrivals, and only the desktop
  // layout has it; a touch desktop has just as much room as a mouse one. Renamed because `compact` now
  // means "mouse-sized controls" everywhere else in the app, and two different questions under one name
  // in one file is how they end up conflated.
  const narrow = useLayoutMode() !== "desktop";
  // The tab is controlled when the host passes `activeTab` (its Hatch banner drives the Disruptions tab);
  // otherwise it's internal. Either way `setTab` updates the internal fallback AND reports via onTabChange,
  // so the host can clear its Hatch selection when the user picks another tab.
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
    // data-snap="sections": in the merged sheet the mid snap measures from here (below any Hatch banner the
    // host renders above the board) so a full 5 rows show at mid instead of the banner eating into them.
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
              // Merged tabs are the bare (mobile/tablet) layout — 8px trailing space, matching the other
              // lists (StopTimeline / ServicesBoard). The desktop split below gets none.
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
          {/* Each board renders only when it has services. Departures (primary) fills the panel and
              scrolls; Arrivals (secondary) sizes to its content but is capped at h-40 — unless
              Departures is short, in which case it grows past the cap into the freed space. */}
          {departures.length > 0 && (
            <Section
              className="min-h-0 flex-1"
              ref={departuresRef}
              style={departuresStyle}
            >
              <Heading loading={busy}>Departures</Heading>
              {/* -mx-2: bleed the list past the container p-2 so rows fill full-width. */}
              <ol
                className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1"
                data-snap-list
              >
                {departures.map(row)}
              </ol>
            </Section>
          )}
          {/* Draggable divider only when there's overflow to redistribute; otherwise a plain gap. */}
          {departures.length > 0 &&
            arrivals.length > 0 &&
            arrivalsResizable && (
              <Separator onPointerDown={arrivalsDividerProps.onPointerDown} />
            )}
          {arrivals.length > 0 && (
            // With no Departures above, Arrivals is the only content and fills the panel itself.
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

// Departures board for a bare stop selection.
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

// Merged departures board across all platforms of a rail station (station selection).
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
