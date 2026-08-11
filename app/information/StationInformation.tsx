import { Feed } from "@/types/feed";
import { Focus } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { FIT_PADDING } from "../constants";
import { MapContext, Selected } from "../maps";
import { StopIcon } from "../stop-icon";
import { StationDeparturesBoard } from "./DeparturesBoard";
import { useSelectDeparture } from "./useSelectDeparture";

// Info panel for a rail-station cluster selection: a merged departures board across every platform
// of the station. Mounted (alongside Information) when `selected.station` is set — see app/maps.tsx.
export function StationInformation({
  station,
}: {
  station: NonNullable<Selected["station"]>;
}) {
  const { map, routeMap, shapeMetaMap, mainShapeIds } =
    React.useContext(MapContext);
  const { tripVehicleId, onSelectDeparture } = useSelectDeparture();

  const focus = React.useCallback(() => {
    if (!map) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const s of station.stops) {
      if (s.stop_lat != null && s.stop_lon != null)
        bounds.extend([s.stop_lon, s.stop_lat]);
    }
    if (!bounds.isEmpty())
      map.fitBounds(bounds, { padding: FIT_PADDING, maxZoom: 17 });
  }, [map, station.stops]);

  return (
    <Panel className="right-3 top-3 flex max-h-[calc(100vh-1.5rem)] w-80 flex-col overflow-hidden p-2">
      <div className="flex shrink-0 flex-col gap-2 p-2 pb-0">
        <div className="flex items-center gap-2">
          {/* Clusters are rail stations, so the stop icon takes the metro (train) colour. */}
          <StopIcon feed={Feed.Train} className="size-6 shrink-0" />
          <div className="min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-heading text-md font-semibold"
            >
              {station.name}
            </Marquee>
            <span className="block w-full text-xs text-subheading">
              {station.stopIds.length} platforms
            </span>
          </div>
          <IconButton label="Focus" onClick={focus}>
            <Icon icon={Focus} />
          </IconButton>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 pb-0">
        <StationDeparturesBoard
          stopIds={station.stopIds}
          routeMap={routeMap}
          shapeMetaMap={shapeMetaMap}
          mainShapeIds={mainShapeIds}
          tripVehicleId={tripVehicleId}
          onSelectDeparture={onSelectDeparture}
        />
      </div>
    </Panel>
  );
}
