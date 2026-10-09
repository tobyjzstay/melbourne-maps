import { StopDeparture } from "@/types/departures";
import { Direction, RouteType, Trip } from "@/types/gtfs";
import {
  Accessibility,
  IdCard,
  Loader2,
  Shapes,
  ThermometerSnowflake,
  TrainFront,
  X,
} from "lucide-react";
import React from "react";
import { Chip } from "../components/Chip";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { Summary } from "../components/Summary";
import { getName } from "../filters/format";
import { cn } from "../lib/cn";
import { getFleet } from "../lib/fleet";
import { shapeBounds } from "../lib/geo";
import { findTramRun, tramRunIdentity } from "../lib/tram-run";
import {
  MapContext,
  Selected,
  SelectedContext,
  TramRunsContext,
} from "../map/maps";
import { RouteIcon } from "../components/RouteIcon";
import { getFitPadding } from "../hooks/useLayoutMode";
import { getTramTrackerRun } from "../util";

// Info panel for a "dummy" fleet selection: a vehicle searched by fleet number that isn't live right now
// (see Selected.fleet / SearchBar). Shows the class/image getFleet derives from the number. For a tram we can
// still locate the physical vehicle — a one-shot TramTracker query by fleet number; if it's out on a run we
// hand off to the full Information panel (a synthetic departure carrying the fleet number), which highlights
// its line and shows the live timeline. Mounted in place of Information while `selected.fleet` is set.
export function FleetInformation({
  fleet: sel,
  bare = false,
  fill = false,
}: {
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
  // Stretch to the slot's height instead of sizing to content — for the tablet side panel, which is
  // pinned to both insets. The desktop cards take only the height their content needs.
  fill?: boolean;
  fleet: NonNullable<Selected["fleet"]>;
}) {
  const { map, routeMap, shapeDetails, shapesMap } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const { vehicleId, routeType } = sel;
  const isTram = routeType === RouteType.Tram;
  const fleet = getFleet(routeType, vehicleId) ?? {};
  const { image, label: _label, name, accessible, airConditioned, ids } = fleet;
  const label = _label ?? "";
  const className = name && label ? `${name} (${label})` : label || name || "";
  const number = ids?.map((id) => id.id).join(", ") || vehicleId;
  const units = ids?.map((id) => id.unit).join(", ");

  // One-shot TramTracker lookup by fleet number (trams only). Keyed by the fleet number (like
  // useTramTrackerRun) so we never reset state synchronously in the effect — until the fetch for the
  // current number lands, we treat it as still loading. `null` run = not out / unavailable.
  const [state, setState] = React.useState<{
    key: string;
    run: Awaited<ReturnType<typeof getTramTrackerRun>> | null;
  }>({ key: "", run: null });
  // The network sweep usually already knows this tram — route, direction and destination — so a searched
  // tram can hand off instantly instead of waiting on a per-tram call. Fall back to that call when the
  // sweep hasn't landed, doesn't have it, or saw it only at a stop serving both directions (`up` null),
  // since a guessed direction picks the wrong way's stopping pattern.
  //
  // From /api/sync rather than the sweep: this panel opens from a SEARCH ROW, which can be reached with
  // the tram mode switched off — and with it off nothing is sweeping. It also used to be a second
  // poller, starting ~300 upstream board calls merely by mounting.
  const liveTrams = React.useContext(TramRunsContext);
  // The shared resolver, so this panel and the search row it was opened from cannot disagree about what
  // the tram is running (see tramRunIdentity). No `placed`: nothing else has this tram on the map yet —
  // locating it is what this panel is for — so a remembered sighting must not answer for it.
  //
  // Still gated on a stated direction, which is this panel's own requirement rather than the resolver's:
  // the handoff below picks a stopping pattern by direction, and a guess picks the wrong way's.
  const identity = tramRunIdentity(vehicleId, liveTrams, {
    routeMap,
    shapeDetails,
  });
  const fromSweep =
    identity && identity.from !== "unplaced" && identity.up != null
      ? identity
      : undefined;
  // A tram whose only answer is an out-of-sync run hands off like any other, so it gets the full panel:
  // its route's representative pattern as a stop timeline, and the line on the map.
  //
  // What it does NOT get is a SCHEDULE, and that falls out of machinery that already exists rather than
  // anything here: the tram is in no sweep, so `sweepMatchedTrip` is false, so `vehicleServiceDate` is
  // null, so every scheduled cell is blank (see index.tsx). Its TramTracker estimates are absent for the
  // same reason the run was rejected. The pattern is shown, a timetable is not claimed — the same rule a
  // tram with no matched trip already follows.
  //
  // Nor does it get a POSITION: a marker comes from the sweep's tram list or the GTFS-R feed, and this
  // tram is in neither.
  const unplacedRun =
    identity?.from === "unplaced" && identity.up != null ? identity : null;
  React.useEffect(() => {
    // Nothing to ask: either the sweep has it, or its answer is the stale run we already hold.
    if (!isTram || fromSweep || unplacedRun) return;
    let cancelled = false;
    getTramTrackerRun(vehicleId)
      .then((run) => !cancelled && setState({ key: vehicleId, run }))
      .catch(() => !cancelled && setState({ key: vehicleId, run: null }));
    return () => {
      cancelled = true;
    };
    // unplacedRun is a fresh object each render, but only ever read as a gate — when it is set the effect
    // returns at once, and when it isn't it is a stable null. So listing it costs nothing.
  }, [vehicleId, isTram, fromSweep, unplacedRun]);
  // Located once EITHER source has an answer: the sweep, or this number's own lookup landing.
  const resolved = !!fromSweep || !!unplacedRun || state.key === vehicleId;
  const run = state.key === vehicleId ? state.run : null;
  const routeNo =
    fromSweep?.routeNo ?? unplacedRun?.routeNo ?? run?.routeNo ?? "";
  const up =
    (fromSweep ?? unplacedRun)?.up === true ||
    (!fromSweep && !unplacedRun && !!run?.up);

  // Located: hand off to the full panel. Build the tram's current run as a synthetic departure (carrying the
  // fleet number so the header/fleet + TramTracker overlay resolve) plus its representative trip, then fit
  // its line. Replaces the selection (drops `fleet`), so Information takes over from here.
  React.useEffect(() => {
    if (!isTram || !resolved || !routeNo) return;
    const hit = findTramRun(routeNo, up, routeMap, shapeDetails);
    if (!hit) return;
    const { routeId, id: shapeId, headsign, tripId } = hit;
    const directionId = up ? 1 : 0;
    const destination = getName(RouteType.Tram, headsign) || routeNo;
    const trip: Trip = {
      trip_id: tripId,
      route_id: routeId as Trip["route_id"],
      shape_id: shapeId,
      trip_headsign: headsign,
      direction_id: directionId as Direction,
      service_id: "",
    };
    const departure: StopDeparture = {
      tripId,
      routeId,
      routeType: RouteType.Tram,
      routeNumber: routeNo,
      destination,
      directionId,
      shapeId,
      scheduled: new Date().toISOString(),
      estimated: null,
      vehicleRef: vehicleId,
      vehicleNo: Number(vehicleId) || null,
    };
    // Keep `fleet` set: it marks this as FOLLOW-THIS-TRAM (rather than a service the user picked),
    // which is what lets the info panel re-derive the trip when the tram turns onto its next run.
    setSelected((prev) => ({ ...prev, trip, departure }));
    const shapes = shapesMap?.get(shapeId);
    if (map && shapes) {
      const b = shapeBounds(shapes);
      if (b)
        requestAnimationFrame(() =>
          map.fitBounds(b, { padding: getFitPadding() }),
        );
    }
  }, [
    isTram,
    resolved,
    up,
    routeNo,
    routeMap,
    shapeDetails,
    shapesMap,
    map,
    vehicleId,
    setSelected,
  ]);

  // A tram whose TramTracker lookup is still in flight — show the timeline's loading spinner meanwhile (a
  // running tram hands off to the full panel; a not-out / non-tram one just stays N/A).
  const locating = isTram && !resolved;

  const body = (
    <>
      {/* Same shape as Information's vehicle header — route icon + headsign + fleet chips — but a not-live
          vehicle has no route or live headsign, so those render N/A (see the search row). */}
      <Summary className="flex-col">
        <div className="flex items-center gap-2">
          {/* No route for a not-live vehicle → RouteIcon shows its N/A badge in the mode colour. */}
          <RouteIcon routeType={routeType} size="xl" />
          <div className="group min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-lg compact:text-base font-semibold"
            >
              N/A
            </Marquee>
            <Marquee className="block min-h-5 w-full text-sm text-ptv-mid-grey compact:min-h-4 compact:text-xs">
              N/A
            </Marquee>
          </div>
          {/* Always an X (close) — dismissing deselects. See Information. */}
          <IconButton label="Close" onClick={() => setSelected({})}>
            <Icon icon={X} />
          </IconButton>
        </div>
        <div className="flex min-h-4 flex-wrap items-center gap-2 text-sm compact:text-xs">
          {number && (
            <Chip
              icon={IdCard}
              title={"ID" + (number.includes(",") ? "s" : "")}
            >
              {number}
            </Chip>
          )}
          {units && (
            <Chip
              icon={TrainFront}
              title={"Unit" + (units.includes(",") ? "s" : "")}
            >
              {units}
            </Chip>
          )}
          {className && (
            <Chip icon={Shapes} title="Class">
              {className}
            </Chip>
          )}
          {accessible && <Icon icon={Accessibility} label="Accessible" />}
          {airConditioned && (
            <Icon icon={ThermometerSnowflake} label="Air Conditioned" />
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img alt={label} className="block h-8 select-none" src={image} />
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div aria-hidden data-snap="peek" />}
      {locating && (
        // Same spinner + container as the stop timeline's loading state.
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex list-placeholder items-center justify-center">
            <Loader2 className="animate-spin" />
          </div>
        </div>
      )}
    </>
  );

  return bare ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{body}</div>
  ) : (
    <Panel
      className={cn(
        "pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden",
        fill && "h-full",
      )}
      flow
    >
      {body}
    </Panel>
  );
}
