import { RouteType, Stop } from "@/types/gtfs";
import { Bug, Focus, X } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { InfoChip } from "../components/InfoChip";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { Summary } from "../components/Summary";
import { MAP } from "../constants";
import { stationCode } from "../lib/rail-stations";
import { MapContext, Selected, SelectedContext } from "../maps";
import { RouteIcon } from "../route-icon";
import { getFitOffset, getFitPadding } from "../useLayoutMode";
import { MapSettingsContext } from "../useMapSettings";
import { StationDeparturesBoard } from "./DeparturesBoard";
import { Platforms, platformStops } from "./Platforms";

// Info panel for a rail-station selection: a merged departures board across every platform
// of the station. Mounted (alongside Information) when `selected.station` is set — see app/maps.tsx.
export function StationInformation({
  station,
  bare = false,
}: {
  station: NonNullable<Selected["station"]>;
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
}) {
  const { map, routeMap, shapeMetaMap, mainShapeIds } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { debugMode } = React.useContext(MapSettingsContext);

  const focus = React.useCallback(() => {
    if (!map) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const s of station.stops) {
      if (s.stop_lat != null && s.stop_lon != null)
        bounds.extend([s.stop_lon, s.stop_lat]);
    }
    if (!bounds.isEmpty())
      map.fitBounds(bounds, { padding: getFitPadding(), maxZoom: 17 });
  }, [map, station.stops]);

  // The station's coded platforms (Southern Cross etc. have none → no Platforms list). Selecting a row
  // drills into that platform stop and flies to it, exactly like clicking its circle on the map.
  const platforms = React.useMemo(
    () => platformStops(station.stops),
    [station.stops],
  );
  const selectPlatform = React.useCallback(
    (stop: Stop) => {
      setSelected({ stop });
      if (map && stop.stop_lat != null && stop.stop_lon != null)
        map.flyTo({
          center: [stop.stop_lon, stop.stop_lat],
          zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.stop),
          offset: getFitOffset(),
        });
    },
    [map, setSelected],
  );

  const body = (
    <>
      <Summary className="flex-col">
        <div className="flex items-center gap-2">
          {/* Station route-badge: its code (e.g. "MCE") in the metro (train) colour with white text. */}
          <RouteIcon
            routeType={RouteType.UrbanRail}
            code={stationCode(station.id)}
            size="lg"
          />
          <div className="min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-heading text-lg md:text-base font-semibold"
            >
              {station.name}
            </Marquee>
          </div>
          <IconButton label="Focus" onClick={focus}>
            <Icon icon={Focus} />
          </IconButton>
          {/* Always an X (close) — dismissing deselects. See Information. */}
          <IconButton label="Close" onClick={() => setSelected({})}>
            <Icon icon={X} />
          </IconButton>
        </div>
        {process.env.NODE_ENV === "development" && debugMode && (
          <div className="flex min-h-4 flex-wrap items-center gap-2 text-sm md:text-xs">
            {/* The parent-station stop_id (e.g. "vic:rail:ARR") and its platform stop_ids. */}
            <InfoChip icon={Bug} title="Station ID">
              {station.id}
            </InfoChip>
            {station.stopIds.length > 0 && (
              <InfoChip icon={Bug} title="Platform IDs">
                {station.stopIds.join(", ")}
              </InfoChip>
            )}
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div data-snap="peek" aria-hidden />}
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 px-4"
        style={{ paddingBottom: bare ? 0 : "8px" }}
      >
        {/* Desktop shows Platforms as its own section above the departures board (like Connections on a
            stop); the merged layouts fold it into the board as the last tab instead. */}
        {!bare && platforms.length > 0 && (
          <Platforms stops={station.stops} onSelect={selectPlatform} />
        )}
        <StationDeparturesBoard
          stopIds={station.stopIds}
          routeMap={routeMap}
          shapeMetaMap={shapeMetaMap}
          mainShapeIds={mainShapeIds}
          platforms={
            bare && platforms.length > 0 ? (
              <Platforms stops={station.stops} onSelect={selectPlatform} bare />
            ) : undefined
          }
        />
      </div>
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
