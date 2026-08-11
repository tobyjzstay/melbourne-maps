import { StopDeparture } from "@/types/departures";
import { Route } from "@/types/gtfs";
import { Accessibility, Loader2 } from "lucide-react";
import React from "react";
import { Heading } from "../components/Heading";
import { Icon } from "../components/Icon";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { getFleet } from "../lib/fleet";
import { variantSuffix } from "../lib/variants";
import { RouteIcon } from "../route-icon";
import { ShapeMeta } from "../util";
import { useStationDepartures, useStopDepartures } from "./hooks";
import { SourceBadge } from "./SourceBadge";
import { StopTimes } from "./StopTimes";

export function DepartureRow({
  d,
  routeMap,
  shapeMetaMap,
  mainShapeIds,
  tripVehicleId,
  onSelect,
}: {
  d: StopDeparture;
  routeMap: Map<string, Route> | null | undefined;
  shapeMetaMap: Map<string, ShapeMeta> | null | undefined;
  mainShapeIds: Set<string> | null | undefined;
  // Live vehicle id per GTFS trip_id — lets a row resolve the same vehicle a click would open
  // (arrivals are PTV terminus rows with no vehicleRef, but often match a live vehicle by trip).
  tripVehicleId: Map<string, string> | null | undefined;
  onSelect: (d: StopDeparture) => void;
}) {
  const route = routeMap?.get(d.routeId);
  // Variant suffix (e.g. tram "a"/"d"): use the source's explicit suffix (TramTracker RouteNo)
  // when present, else derive it from the trip's shape.
  const depKind = d.shapeId ? shapeMetaMap?.get(d.shapeId)?.kind : undefined;
  const isMain = !!d.shapeId && !!mainShapeIds?.has(d.shapeId);
  const suffix = route
    ? (d.suffix ?? variantSuffix(depKind, route.route_type, isMain))
    : "";
  // Accessibility from the physical vehicle's fleet class, for any mode — getFleet resolves
  // tram/metro/V-Line from the raw vehicle id. Resolve that id exactly as the click does: the
  // row's own vehicleRef/number, else the live vehicle matched by trip (so a clickable arrival
  // shows the same accessibility its info card would). Same source the info panel uses.
  const fleetId =
    d.vehicleRef ??
    (d.vehicleNo != null ? String(d.vehicleNo) : null) ??
    (d.tripId ? tripVehicleId?.get(d.tripId) : null) ??
    null;
  const accessible = !!fleetId && !!getFleet(d.routeType, fleetId)?.accessible;
  const select = () => onSelect(d);
  return (
    <li
      // px-2 re-insets the content to line up with the padded header; the fill spans full-width
      // because the <ol> is bled past the container p-2 (-mx-2 there).
      className="group flex cursor-pointer items-center gap-1 rounded px-2 py-1 hover:bg-hover focus:bg-focus"
      role="button"
      tabIndex={0}
      onClick={select}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select();
        }
      }}
    >
      {route && <RouteIcon route={route} suffix={suffix} />}
      <Marquee className="min-w-0 flex-1 font-semibold text-xs">
        {d.destination || d.routeNumber}
      </Marquee>
      {accessible && <Icon icon={Accessibility} label="Accessible" />}
      <StopTimes
        scheduled={d.scheduled}
        estimatedTt={d.estimatedTt}
        estimatedPtv={d.estimatedPtv}
      />
    </li>
  );
}

// Shared board presentation for both a single stop and a whole station: split into Departures
// (boardable here) and Arrivals (drop-off-only, terminating here). Each heading stays fixed while
// its rows scroll. Fed pre-fetched rows so the same view serves a stop or a merged station board.
type ViewProps = {
  routeMap: Map<string, Route> | null | undefined;
  // Shape metadata (shape_id → meta) — supplies each departure's variant role (meta.kind) so its icon
  // shows the route variant (e.g. tram "a"/"d").
  shapeMetaMap: Map<string, ShapeMeta> | null | undefined;
  // Shared "main route" set — keeps the departure icon's suffix consistent with the filter.
  mainShapeIds: Set<string> | null | undefined;
  // Live vehicle id per trip_id, so a row's accessibility matches the vehicle a click opens.
  tripVehicleId: Map<string, string> | null | undefined;
  onSelectDeparture: (departure: StopDeparture) => void;
};

function DeparturesView({
  rows,
  loading,
  routeMap,
  shapeMetaMap,
  mainShapeIds,
  tripVehicleId,
  onSelectDeparture,
}: ViewProps & { rows: StopDeparture[]; loading: boolean }) {
  const departures = rows.filter((d) => !d.dropOffOnly);
  const arrivals = rows.filter((d) => d.dropOffOnly);

  const row = (d: StopDeparture, i: number) => (
    <DepartureRow
      key={`${d.tripId}-${i}`}
      d={d}
      routeMap={routeMap}
      shapeMetaMap={shapeMetaMap}
      mainShapeIds={mainShapeIds}
      tripVehicleId={tripVehicleId}
      onSelect={onSelectDeparture}
    />
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {loading ? (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="animate-spin" />
        </div>
      ) : departures.length === 0 && arrivals.length === 0 ? (
        <div className="flex h-20 items-center justify-center text-xs text-zinc-500">
          No upcoming services
        </div>
      ) : (
        <>
          {/* Each board renders only when it has services. Both size to their content and
              share leftover room, but Departures keeps priority: Arrivals shrinks first (huge
              flex-shrink) so a short Departures list shows in full while Arrivals absorbs the
              overflow and scrolls; Departures only scrolls once Arrivals has collapsed. */}
          {departures.length > 0 && (
            <Section className="min-h-0 grow shrink basis-auto">
              <Heading>
                <div className="flex w-full items-center justify-between gap-1">
                  Departures
                  <SourceBadge rows={departures} />
                </div>
              </Heading>
              {/* -mx-2: bleed the list past the container p-2 so rows fill full-width. */}
              <ol className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1">
                {departures.map(row)}
              </ol>
            </Section>
          )}
          {arrivals.length > 0 && (
            <Section className="min-h-40 grow shrink-[9999] basis-auto">
              <Heading>
                <div className="flex w-full items-center justify-between gap-1">
                  Arrivals
                  <SourceBadge rows={arrivals} />
                </div>
              </Heading>
              <ol className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1">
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
  ...view
}: ViewProps & { stopId: string }) {
  const { data, loading } = useStopDepartures(stopId);
  return (
    <DeparturesView rows={data?.departures ?? []} loading={loading} {...view} />
  );
});

// Merged departures board across all platforms of a rail station (cluster selection).
export const StationDeparturesBoard = React.memo(
  function StationDeparturesBoard({
    stopIds,
    ...view
  }: ViewProps & { stopIds: string[] }) {
    const { data, loading } = useStationDepartures(stopIds);
    return (
      <DeparturesView
        rows={data?.departures ?? []}
        loading={loading}
        {...view}
      />
    );
  },
);
