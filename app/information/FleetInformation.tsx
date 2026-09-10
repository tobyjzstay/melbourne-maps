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
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { InfoChip } from "../components/InfoChip";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { Summary } from "../components/Summary";
import { getName } from "../filters/format";
import { cn } from "../lib/cn";
import { getFleet } from "../lib/fleet";
import { shapeBounds } from "../lib/geo";
import { useLiveTrams } from "../lib/live-trams";
import { findTramRun } from "../lib/tram-run";
import { MapContext, Selected, SelectedContext } from "../maps";
import { RouteIcon } from "../route-icon";
import { getFitPadding } from "../useLayoutMode";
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
  fleet: NonNullable<Selected["fleet"]>;
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
  // Stretch to the slot's height instead of sizing to content — for the tablet side panel, which is
  // pinned to both insets. The desktop cards take only the height their content needs.
  fill?: boolean;
}) {
  const { map, routeMap, shapeMetaMap, shapesMap } =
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
  const liveTrams = useLiveTrams();
  const sighting = liveTrams.byFleet.get(vehicleId);
  const fromSweep = sighting?.up != null ? sighting : undefined;
  React.useEffect(() => {
    if (!isTram || fromSweep) return;
    let cancelled = false;
    getTramTrackerRun(vehicleId)
      .then((run) => !cancelled && setState({ key: vehicleId, run }))
      .catch(() => !cancelled && setState({ key: vehicleId, run: null }));
    return () => {
      cancelled = true;
    };
  }, [vehicleId, isTram, fromSweep]);
  // Located once EITHER source has an answer: the sweep, or this number's own lookup landing.
  const resolved = !!fromSweep || state.key === vehicleId;
  const run = state.key === vehicleId ? state.run : null;
  const routeNo = fromSweep?.routeNo ?? run?.routeNo ?? "";
  const up = fromSweep ? fromSweep.up === true : !!run?.up;

  // Located: hand off to the full panel. Build the tram's current run as a synthetic departure (carrying the
  // fleet number so the header/fleet + TramTracker overlay resolve) plus its representative trip, then fit
  // its line. Replaces the selection (drops `fleet`), so Information takes over from here.
  React.useEffect(() => {
    if (!isTram || !resolved || !routeNo) return;
    const hit = findTramRun(routeNo, up, routeMap, shapeMetaMap);
    if (!hit) return;
    const { routeId, shapeId, meta } = hit;
    const directionId = up ? 1 : 0;
    const destination = getName(RouteType.Tram, meta.headsign ?? "") || routeNo;
    const trip: Trip = {
      trip_id: meta.trip_id,
      route_id: routeId as Trip["route_id"],
      shape_id: shapeId,
      trip_headsign: meta.headsign,
      direction_id: directionId as Direction,
      service_id: "",
    };
    const departure: StopDeparture = {
      tripId: meta.trip_id,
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
    shapeMetaMap,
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
          <RouteIcon size="xl" routeType={routeType} />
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
            <InfoChip
              icon={IdCard}
              title={"ID" + (number.includes(",") ? "s" : "")}
            >
              {number}
            </InfoChip>
          )}
          {units && (
            <InfoChip
              icon={TrainFront}
              title={"Unit" + (units.includes(",") ? "s" : "")}
            >
              {units}
            </InfoChip>
          )}
          {className && (
            <InfoChip icon={Shapes} title="Class">
              {className}
            </InfoChip>
          )}
          {accessible && <Icon icon={Accessibility} label="Accessible" />}
          {airConditioned && (
            <Icon icon={ThermometerSnowflake} label="Air Conditioned" />
          )}
        </div>
        {image && (
          <div className="flex w-fit items-center justify-center">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={image} alt={label} className="block h-8 select-none" />
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div data-snap="peek" aria-hidden />}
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
      flow
      className={cn(
        "pointer-events-auto flex w-(--panel-width) shrink-0 flex-col overflow-hidden",
        fill && "h-full",
      )}
    >
      {body}
    </Panel>
  );
}
