import { RouteType } from "@/types/gtfs";
import { Stop } from "@/types/stop";
import { Bug, Focus, X } from "lucide-react";
import maplibregl from "maplibre-gl";
import React from "react";
import { Chip } from "../components/Chip";
import { Alert } from "../components/Hatch";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { Marquee } from "../components/Marquee";
import { Panel } from "../components/Panel";
import { Summary } from "../components/Summary";
import { cn } from "../lib/cn";
import { countActiveDisruptions } from "../lib/disruptions";
import { stationCode } from "../lib/rail-stations";
import { MapContext, Selected, SelectedContext } from "../map/maps";
import { RouteIcon } from "../components/RouteIcon";
import { SheetContext } from "../SheetContext";
import { useSelectionDisruptions } from "../hooks/useDisruptions";
import { focusZoom, getFitOffset, getFitPadding } from "../hooks/useLayoutMode";
import { MapSettingsContext } from "../hooks/useMapSettings";
import { StationDeparturesBoard } from "./DeparturesBoard";
import { Disruptions } from "./Disruptions";
import { Platforms, platformStops } from "./Platforms";
import { useResizableSecondary } from "./useResizableSecondary";

// A rail station's panel: a merged departures board across all its platforms. Mounted alongside Information
// when `selected.station` is set.
export function StationInformation({
  station,
  bare = false,
  fill = false,
}: {
  // See Filters: strips the floating card for the responsive shell.
  bare?: boolean;
  // Stretch to the slot's height, for the tablet side panel pinned to both insets.
  fill?: boolean;
  station: NonNullable<Selected["station"]>;
}) {
  const { map, routeMap, shapeDetails, mainShapeIds } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  // Rail alerts name the parent station (location_type=1), so ask about the station and its platforms.
  const stationDisruptions = useSelectionDisruptions(undefined, [
    station.id,
    ...station.stopIds,
  ]);
  // All upcoming ⇒ grey hatch, and none on the merged layout (the board's Disruptions tab carries it).
  // Mirrors the stop/route panel.
  const disruptionsUpcoming =
    stationDisruptions.length > 0 &&
    countActiveDisruptions(stationDisruptions) === 0;
  // A banner appearing pushes the board down, but the sheet measured its mid snap from the old top and
  // can't see the change, so nudge it to re-measure. As in the stop/route panel.
  const { remeasure } = React.useContext(SheetContext);
  const hasDisruptionsBanner = stationDisruptions.length > 0;
  const bannerMounted = React.useRef(false);
  React.useEffect(() => {
    if (!bannerMounted.current) {
      bannerMounted.current = true;
      return;
    }
    remeasure();
  }, [hasDisruptionsBanner, remeasure]);

  // Reset when the station changes (state adjusted during render: the panel stays mounted).
  const [disruptionsOpen, setDisruptionsOpen] = React.useState(false);
  const [prevStationId, setPrevStationId] = React.useState(station.id);
  if (prevStationId !== station.id) {
    setPrevStationId(station.id);
    setDisruptionsOpen(false);
  }

  // Caps the expanded disruptions accordion (desktop) so the departures board, the primary, keeps its floor
  // (with Platforms reserved above). No secondary: the board owns its Departures/Arrivals split.
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const boardRef = React.useRef<HTMLDivElement>(null);
  const alertsRef = React.useRef<HTMLDivElement>(null);
  const noSecondaryRef = React.useRef<HTMLDivElement>(null);
  const { alertsMax } = useResizableSecondary(
    bodyRef,
    boardRef,
    noSecondaryRef,
    `${stationDisruptions.length}:${disruptionsOpen}`,
    station.id,
    alertsRef,
  );

  const focus = React.useCallback(() => {
    if (!map) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const s of station.stops) {
      if (s.lat != null && s.lon != null) bounds.extend([s.lon, s.lat]);
    }
    if (!bounds.isEmpty())
      map.fitBounds(bounds, {
        padding: getFitPadding(),
        maxZoom: focusZoom(),
      });
  }, [map, station.stops]);

  // Southern Cross etc. have no coded platforms, so no list. Selecting a row drills into that platform
  // stop, like clicking its circle on the map.
  const platforms = React.useMemo(
    () => platformStops(station.stops),
    [station.stops],
  );
  const selectPlatform = React.useCallback(
    (stop: Stop) => {
      setSelected({ stop });
      if (map && stop.lat != null && stop.lon != null)
        map.flyTo({
          center: [stop.lon, stop.lat],
          zoom: Math.max(map.getZoom() ?? 0, focusZoom()),
          offset: getFitOffset(),
        });
    },
    [map, setSelected],
  );

  const body = (
    <>
      <Summary className="flex-col">
        <div className="flex items-center gap-2">
          {/* The station code (e.g. "MCE") in the metro colour. */}
          <RouteIcon
            code={stationCode(station.id)}
            routeType={RouteType.UrbanRail}
            size="xl"
          />
          <div className="min-w-0 flex-1">
            <Marquee
              auto
              className="block w-full text-heading text-lg compact:text-base font-semibold"
            >
              {station.name}
            </Marquee>
          </div>
          <IconButton label="Focus" onClick={focus}>
            <Icon icon={Focus} />
          </IconButton>
          {/* Always close: dismissing deselects. */}
          <IconButton label="Close" onClick={() => setSelected({})}>
            <Icon icon={X} />
          </IconButton>
        </div>
        {process.env.NODE_ENV === "development" && debugMode && (
          <div className="flex min-h-4 flex-wrap items-center gap-2 text-sm compact:text-xs">
            {/* The parent-station stop_id (e.g. "vic:rail:ARR") and its platforms'. */}
            <Chip icon={Bug} title="Station ID">
              {station.id}
            </Chip>
            {station.stopIds.length > 0 && (
              <Chip icon={Bug} title="Platform IDs">
                {station.stopIds.join(", ")}
              </Chip>
            )}
          </div>
        )}
      </Summary>
      {/* Sheet peek boundary: the header is what the smallest snap shows. */}
      {bare && <div aria-hidden data-snap="peek" />}
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 px-4"
        ref={bodyRef}
        style={{ paddingBottom: bare ? 0 : "8px" }}
      >
        {/* An accordion on desktop, a board tab on the merged layout. Open on desktop it caps at
            `alertsMax` rather than splitting 50/50. Skipped on the merged layout when nothing is
            active: an all-upcoming list doesn't earn a banner above the fold, and the board's tab still
            carries it. */}
        {stationDisruptions.length > 0 && !(bare && disruptionsUpcoming) && (
          <div
            className={cn(
              disruptionsOpen && !bare
                ? alertsMax != null
                  ? "flex min-h-0 shrink-0 flex-col"
                  : "flex min-h-0 flex-1 flex-col"
                : "shrink-0",
            )}
            ref={disruptionsOpen && !bare ? alertsRef : undefined}
            style={
              disruptionsOpen && !bare && alertsMax != null
                ? { maxHeight: alertsMax }
                : undefined
            }
          >
            <Alert
              chevron={!bare}
              count={stationDisruptions.length}
              onClick={() =>
                bare ? setDisruptionsOpen(true) : setDisruptionsOpen((o) => !o)
              }
              open={disruptionsOpen}
              upcoming={disruptionsUpcoming}
              variant="disruption"
            />
            {disruptionsOpen && !bare && (
              <div className="min-h-0 flex-1 overflow-y-auto pt-2">
                <Disruptions items={stationDisruptions} routeMap={routeMap} />
              </div>
            )}
          </div>
        )}
        {/* Desktop shows Platforms as a section above the board (like Connections on a stop); the merged
            layout folds Platforms and Disruptions into the board as tabs. */}
        {!bare && platforms.length > 0 && (
          <Platforms onSelect={selectPlatform} stops={station.stops} />
        )}
        {/* So the accordion's cap can measure the board as its primary content. */}
        <div className="flex min-h-0 flex-1 flex-col" ref={boardRef}>
          <StationDeparturesBoard
            activeTab={bare && disruptionsOpen ? "disruptions" : undefined}
            disruptions={
              bare && stationDisruptions.length > 0 ? (
                <div
                  className="flex min-h-0 flex-1 flex-col overflow-y-auto"
                  data-snap-list
                >
                  <Disruptions items={stationDisruptions} routeMap={routeMap} />
                </div>
              ) : undefined
            }
            mainShapeIds={mainShapeIds}
            onTabChange={(t) => setDisruptionsOpen(t === "disruptions")}
            platforms={
              bare && platforms.length > 0 ? (
                <Platforms
                  bare
                  onSelect={selectPlatform}
                  stops={station.stops}
                />
              ) : undefined
            }
            routeMap={routeMap}
            shapeDetails={shapeDetails}
            stopIds={station.stopIds}
          />
        </div>
      </div>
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
