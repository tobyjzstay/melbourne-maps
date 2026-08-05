import { StopDeparture } from "@/types/departures";
import { Route } from "@/types/gtfs";
import { Loader2 } from "lucide-react";
import React from "react";
import { Heading } from "../components/Heading";
import { Section } from "../components/Section";
import { VariantKind, variantSuffix } from "../lib/variants";
import { Icon } from "../route-icon";
import { useStopDepartures } from "./hooks";
import { SourceBadge } from "./SourceBadge";
import { StopTimes } from "./StopTimes";

// TramTracker-style board for a bare stop selection: the next services, each with a route
// badge, destination and time. The heading (and Connections above) stay fixed while the rows
// scroll — the <ol> is the scroll region.
export const DeparturesBoard = React.memo(function DeparturesBoard({
  stopId,
  routeMap,
  variantKinds,
  onSelectDeparture,
}: {
  stopId: string;
  routeMap: Map<string, Route> | null | undefined;
  // shape_id → variant role, so each departure's icon shows its route variant
  // (e.g. tram "a"/"d" suffix) rather than the bare route.
  variantKinds: Map<string, VariantKind> | null | undefined;
  onSelectDeparture: (departure: StopDeparture) => void;
}) {
  const { data, loading } = useStopDepartures(stopId);
  const departures = data?.departures ?? [];

  return (
    <Section className="min-h-0 flex-1">
      <Heading>
        <div className="flex w-full items-center justify-between gap-1">
          Departures
          <SourceBadge rows={departures} />
        </div>
      </Heading>

      {loading ? (
        <div className="flex h-20 items-center justify-center">
          <Loader2 className="animate-spin text-ptv-light-warm-grey" />
        </div>
      ) : departures.length === 0 ? (
        <div className="flex h-20 items-center justify-center text-xs text-zinc-500">No upcoming services</div>
      ) : (
        // -mx-2: bleed the list past the container p-2 so rows fill full-width. This list is the
        // scroll region, so the Departures heading (and Connections) above it stay put.
        <ol className="-mx-2 min-h-0 flex-1 overflow-y-auto pr-1">
          {departures.map((d, i) => {
            const route = routeMap?.get(d.routeId);
            // Variant suffix (e.g. tram "a"/"d"): use the source's explicit suffix
            // (TramTracker RouteNo) when present, else derive it from the trip's shape.
            const suffix = route
              ? (d.suffix ?? variantSuffix(d.shapeId ? variantKinds?.get(d.shapeId) : undefined, route.route_type))
              : "";
            const select = () => onSelectDeparture(d);
            return (
              <li
                key={`${d.tripId}-${i}`}
                // px-2 re-insets the content to line up with the padded header; the fill
                // spans full-width because the <ol> above is bled past the container p-2.
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-hover focus:bg-focus"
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
                {route && <Icon route={route} suffix={suffix} />}
                <span className="min-w-0 flex-1 truncate text-xs text-zinc-200">{d.destination || d.routeNumber}</span>

                <StopTimes scheduled={d.scheduled} estimatedTt={d.estimatedTt} estimatedPtv={d.estimatedPtv} />
              </li>
            );
          })}
        </ol>
      )}
    </Section>
  );
});
