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
import { findTramRun } from "../lib/tram-run";
import {
  MapContext,
  Selected,
  SelectedContext,
} from "../map/maps";
import { RouteIcon } from "../components/RouteIcon";
import { getFitPadding } from "../hooks/useLayoutMode";
import { getTramTrackerRun } from "../util";

// Info panel for a fleet number searched while not live (see Selected.fleet / SearchBar): the class and image
// getFleet derives from the number. A tram can still be located with a one-shot TramTracker query; if it's
// out on a run we hand off to the full Information panel via a synthetic departure carrying the fleet number.
export function FleetInformation({
  fleet: sel,
  bare = false,
  fill = false,
}: {
  // See Filters: strips the floating card for the responsive shell.
  bare?: boolean;
  // Stretch to the slot's height, for the tablet side panel pinned to both insets.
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

  // Keyed by the fleet number (like useTramTrackerRun) so the effect never resets state synchronously: until
  // this number's fetch lands, it's still loading. `null` run = not out / unavailable.
  const [state, setState] = React.useState<{
    key: string;
    run: Awaited<ReturnType<typeof getTramTrackerRun>> | null;
  }>({ key: "", run: null });
  // The network sweep usually already knows this tram, so the hand-off can be instant. Fall back to the
  // per-tram call when the sweep hasn't landed, lacks it, or saw it only at a stop serving both directions
  // (`up` null): a guessed direction picks the wrong stopping pattern.
  //
  // A tram whose only answer is an out-of-sync run still hands off and gets its route's representative pattern,
  // but no schedule: it's in no sweep, so `vehicleServiceDate` is null (see index.tsx), the rule any tram with
  // no matched trip follows.
  React.useEffect(() => {
    if (!isTram) return;
    let cancelled = false;
    getTramTrackerRun(vehicleId)
      .then((run) => !cancelled && setState({ key: vehicleId, run }))
      .catch(() => !cancelled && setState({ key: vehicleId, run: null }));
    return () => {
      cancelled = true;
    };
  }, [vehicleId, isTram]);
  const resolved = state.key === vehicleId;
  const run = state.key === vehicleId ? state.run : null;
  const routeNo = run?.routeNo ?? "";
  const up = !!run?.up;

  // Located: replace the selection with the tram's current run as a synthetic departure (the fleet number lets
  // the header and TramTracker overlay resolve) plus its representative trip, and fit its line.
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
    // `fleet` stays set: it marks follow-this-tram (not a picked service), which lets the info panel re-derive
    // the trip when the tram turns onto its next run.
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

  // A tram whose lookup is in flight shows the timeline's spinner; a not-out or non-tram one stays N/A.
  const locating = isTram && !resolved;

  const body = (
    <>
      {/* Information's vehicle header, but a not-live vehicle has no route or live headsign, so those render
          N/A (see the search row). */}
      <Summary className="flex-col">
        <div className="flex items-center gap-2">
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
          {/* Always close: dismissing deselects. */}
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
      {/* Sheet peek boundary: the header is what the smallest snap shows. */}
      {bare && <div aria-hidden data-snap="peek" />}
      {locating && (
        // The stop timeline's loading state.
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
