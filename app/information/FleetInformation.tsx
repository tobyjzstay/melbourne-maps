import { StopDeparture } from "@/types/departures";
import { Direction, Route, RouteType, Trip } from "@/types/gtfs";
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
import { getFleet } from "../lib/fleet";
import { shapeBounds } from "../lib/geo";
import { getRouteCode } from "../lib/routes";
import { MapContext, Selected, SelectedContext } from "../maps";
import { RouteIcon } from "../route-icon";
import { getFitPadding } from "../useLayoutMode";
import { getTramTrackerRun, ShapeMeta } from "../util";

// The best static shape/trip for a tram route running a given direction — the "main" (busiest) pattern, so a
// located tram highlights its usual line. Direction comes from TramTracker's Up flag (Up↔1, Down↔0, matching
// GTFS direction_id, per the info panel's ttRun overlay).
function findTramRun(
  routeNo: string,
  up: boolean,
  routeMap: Map<string, Route> | null,
  shapeMetaMap: Map<string, ShapeMeta> | null,
): { routeId: string; shapeId: string; meta: ShapeMeta } | null {
  if (!routeNo || !routeMap || !shapeMetaMap) return null;
  const dir = up ? Direction.Inbound : Direction.Outbound;
  let best: { routeId: string; shapeId: string; meta: ShapeMeta } | null = null;
  let bestScore = -1;
  for (const [shapeId, meta] of shapeMetaMap) {
    if (meta.direction !== dir) continue;
    const route = routeMap.get(meta.route_id);
    if (!route || route.route_type !== RouteType.Tram) continue;
    if ((getRouteCode(route) ?? "") !== routeNo) continue;
    const score = (meta.kind === "main" ? 1e6 : 0) + (meta.trips ?? 0);
    if (score > bestScore) {
      bestScore = score;
      best = { routeId: meta.route_id, shapeId, meta };
    }
  }
  return best;
}

// Info panel for a "dummy" fleet selection: a vehicle searched by fleet number that isn't live right now
// (see Selected.fleet / SearchBar). Shows the class/image getFleet derives from the number. For a tram we can
// still locate the physical vehicle — a one-shot TramTracker query by fleet number; if it's out on a run we
// hand off to the full Information panel (a synthetic departure carrying the fleet number), which highlights
// its line and shows the live timeline. Mounted in place of Information while `selected.fleet` is set.
export function FleetInformation({
  fleet: sel,
  bare = false,
}: {
  fleet: NonNullable<Selected["fleet"]>;
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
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
  const resolved = state.key === vehicleId; // the current number's lookup has landed
  const run = resolved ? state.run : null;
  const routeNo = run?.routeNo ?? "";

  // Located: hand off to the full panel. Build the tram's current run as a synthetic departure (carrying the
  // fleet number so the header/fleet + TramTracker overlay resolve) plus its representative trip, then fit
  // its line. Replaces the selection (drops `fleet`), so Information takes over from here.
  React.useEffect(() => {
    if (!isTram || !resolved || !routeNo) return;
    const hit = findTramRun(routeNo, !!run?.up, routeMap, shapeMetaMap);
    if (!hit) return;
    const { routeId, shapeId, meta } = hit;
    const directionId = run?.up ? 1 : 0;
    const destination =
      getName(RouteType.Tram, meta.headsign ?? "") || routeNo;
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
    setSelected({ trip, departure });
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
    run,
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
          <RouteIcon size="lg" routeType={routeType} />
          <div className="group min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-lg md:text-base font-semibold"
            >
              N/A
            </Marquee>
            <Marquee className="block min-h-5 w-full text-sm text-ptv-mid-grey md:min-h-4 md:text-xs">
              N/A
            </Marquee>
          </div>
          {/* Always an X (close) — dismissing deselects. See Information. */}
          <IconButton label="Close" onClick={() => setSelected({})}>
            <Icon icon={X} />
          </IconButton>
        </div>
        <div className="flex min-h-4 flex-wrap items-center gap-2 text-sm md:text-xs">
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
          <div className="flex h-20 items-center justify-center">
            <Loader2 className="animate-spin" />
          </div>
        </div>
      )}
    </>
  );

  return bare ? (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{body}</div>
  ) : (
    <Panel flow className="pointer-events-auto flex max-h-[calc(100vh-1.5rem)] w-80 shrink-0 flex-col overflow-hidden">
      {body}
    </Panel>
  );
}
