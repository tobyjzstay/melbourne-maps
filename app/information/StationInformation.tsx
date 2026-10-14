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

// Info panel for a rail-station selection: a merged departures board across every platform
// of the station. Mounted (alongside Information) when `selected.station` is set — see app/map/maps.tsx.
export function StationInformation({
  station,
  bare = false,
  fill = false,
}: {
  // See Filters: strips the floating card for the responsive shell (side panel / bottom sheet).
  bare?: boolean;
  // Stretch to the slot's height instead of sizing to content — for the tablet side panel, which is
  // pinned to both insets. The desktop cards take only the height their content needs.
  fill?: boolean;
  station: NonNullable<Selected["station"]>;
}) {
  const { map, routeMap, shapeDetails, mainShapeIds } =
    React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);
  const { debugMode } = React.useContext(MapSettingsContext);
  // Rail alerts name the parent station (location_type=1), so ask about the station id + its platform
  // ids. Fetched for the open station rather than read out of a network-wide index — see
  // useSelectionDisruptions.
  const stationDisruptions = useSelectionDisruptions(undefined, [
    station.id,
    ...station.stopIds,
  ]);
  // Nothing affecting services yet ⇒ all upcoming: grey hatch, and no hatch at all on the merged layout
  // (the board's Disruptions tab still carries it). Mirrors the stop/route panel.
  const disruptionsUpcoming =
    stationDisruptions.length > 0 &&
    countActiveDisruptions(stationDisruptions) === 0;
  // A disruptions banner appearing pushes the board down, but the sheet measured its mid snap from the
  // board's old top and can't see the change (its body box is pinned to the snap height) — so the board
  // just shows fewer rows. Nudge it to re-measure. Same as the stop/route panel; see the note there.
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

  // Whether the disruptions accordion (desktop) / board tab (merged) is open. Reset when the station
  // changes (adjusting state during render — the panel stays mounted across selections).
  const [disruptionsOpen, setDisruptionsOpen] = React.useState(false);
  const [prevStationId, setPrevStationId] = React.useState(station.id);
  if (prevStationId !== station.id) {
    setPrevStationId(station.id);
    setDisruptionsOpen(false);
  }

  // Cap for the expanded disruptions accordion (desktop): the departures board is the PRIMARY that must
  // keep its floor, so the resize hook measures it (with Platforms reserved above) and returns the max
  // height the accordion can take. `alertsRef` is attached to the open accordion; `boardRef` wraps the
  // board. There's no secondary here (the board owns its own Departures/Arrivals split).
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

  // The station's coded platforms (Southern Cross etc. have none → no Platforms list). Selecting a row
  // drills into that platform stop and flies to it, exactly like clicking its circle on the map.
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
          {/* Station route-badge: its code (e.g. "MCE") in the metro (train) colour with white text. */}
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
          {/* Always an X (close) — dismissing deselects. See Information. */}
          <IconButton label="Close" onClick={() => setSelected({})}>
            <Icon icon={X} />
          </IconButton>
        </div>
        {process.env.NODE_ENV === "development" && debugMode && (
          <div className="flex min-h-4 flex-wrap items-center gap-2 text-sm compact:text-xs">
            {/* The parent-station stop_id (e.g. "vic:rail:ARR") and its platform stop_ids. */}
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
      {/* Sheet peek boundary: the header is the summary shown at the smallest snap. */}
      {bare && <div aria-hidden data-snap="peek" />}
      <div
        className="flex min-h-0 flex-1 flex-col gap-2 px-4"
        ref={bodyRef}
        style={{ paddingBottom: bare ? 0 : "8px" }}
      >
        {/* Disruptions summary — rendered only when there are any, labelled with the count. Interactive:
            an accordion on desktop, a board tab on the merged layout. Desktop-open caps at the measured
            `alertsMax` (leaves the board its floor) rather than a flat 50/50 flex split. */}
        {/* Skipped entirely on the merged layout when nothing is active — an all-upcoming list doesn't earn
            a banner above the fold on a phone, and the board's Disruptions tab still carries it. */}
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
        {/* Desktop shows Platforms as its own section above the departures board (like Connections on a
            stop); the merged layout folds Platforms AND (when there are any) Disruptions into the board as
            tabs, with the Hatch banner above switching to the Disruptions tab. */}
        {!bare && platforms.length > 0 && (
          <Platforms onSelect={selectPlatform} stops={station.stops} />
        )}
        {/* Wrapped so the accordion's cap can measure the board as its primary (keep-a-floor) content. */}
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
