import type { Route } from "@/types/route";
import type { VehicleMeta } from "@/types/vehicle";
import type {
  VehicleDynamic,
  VehicleRecord,
  VehicleResponse,
} from "@/types/vehicles";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { VEHICLES } from "../constants";
import { refreshFromVehicleBatch } from "../lib/live-trams";

/**
 * Every vehicle the map draws, already merged on the server against one snapshot (see
 * app/lib/vehicle-merge.ts), so which marker a tram gets doesn't depend on which of three client timers
 * fired last. The client says which slices it wants and draws the answer. It holds nothing between
 * responses: each is the whole picture, so a lost one costs a tick of staleness (see types/vehicles.ts).
 */

const POLL_MS = VEHICLES.pollIntervalMs;

export type Vehicles = {
  /** Derived rather than reported positions: exactly the rows no fix placed. */
  approximateIds: Set<string>;
  /** A hide gate, like the two below. */
  endedIds: Set<string>;
  /** A trip GTFS-R predicts with no vehicle reporting it. Only the timetable is known, so it lights no
   *  live dot; see vehicleEvidence. */
  ghostIds: Set<string>;
  /** Unioned across sources by the server (see VehiclePlacement.parked). */
  layoverIds: Set<string>;
  markersMapRef: React.RefObject<Map<string, maplibregl.Marker[]>>;
  /** Drawn solid. */
  observedIds: Set<string>;
  /** Its absence is what the layer needs: a tram in neither this set nor a fresh fix is one nothing can
   *  locate. */
  placedTramIds: Set<string>;
  /** A named vehicle placed from a prediction rather than its own fix: RUNNING when nothing corroborates
   *  it, LIVE when something does (`observedIds`). `approximateIds` can't tell it from a TramTracker
   *  estimate, since it holds both. */
  predictedIds: Set<string>;
  /** When the vehicle behind an estimate last reported, for the gates that ask if it has gone quiet. */
  reportedAt: Map<string, number>;
  /** Server clock, ms: the instant every position below is for. */
  timestamp: number;
  unschedulableIds: Set<string>;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  vehicleMetaMap: Map<string, VehicleMeta>;
};

/** Prefixed so it can't collide with a fleet number, and because everything downstream reads a bare id
 *  as rolling stock: a trip id there sent the info panel looking for a vehicle behind a service with
 *  none. */
export const ghostKey = (id: string) => `sched:${id}`;

/** The merged record in the GTFS-R shape the marker layer still speaks. */
function toPosition(
  record: VehicleRecord | VehicleDynamic,
  identity?: VehicleRecord,
): transit_realtime.IVehiclePosition {
  const meta = identity ?? (record as VehicleRecord);
  const ghost = record.placement.source === "trip";
  return {
    // No `vehicle` for a ghost: nothing reports this trip.
    ...(ghost ? {} : { vehicle: { id: record.id } }),
    ...(meta.tripId || meta.meta?.routeId
      ? {
          trip: {
            ...(meta.tripId ? { tripId: meta.tripId } : {}),
            ...(meta.meta?.routeId ? { routeId: meta.meta.routeId } : {}),
            ...(meta.startDate ? { startDate: meta.startDate } : {}),
            ...(meta.startTime ? { startTime: meta.startTime } : {}),
          },
        }
      : {}),
    position: {
      latitude: record.latitude,
      longitude: record.longitude,
      ...(record.bearing != null ? { bearing: record.bearing } : {}),
    },
    timestamp: record.timestamp,
  };
}

export function useVehicles({
  activeFeeds,
  onPinTakenOver,
  routeMap,
  selectedVehicleId,
  setTripShapeMap,
}: {
  activeFeeds: Set<string>;
  /** The pin came back as a different vehicle: something started reporting the trip a ghost stood for,
   *  so the selection has to move with it. See snapshot.byTrip. */
  onPinTakenOver: (vehicle: transit_realtime.IVehiclePosition) => void;
  routeMap: Map<string, Route> | null;
  /** Sent as `pin`: a selected vehicle is drawn with its mode switched off, so selecting a search hit
   *  for a hidden mode keeps working. */
  selectedVehicleId: string | null;
  setTripShapeMap: React.Dispatch<
    React.SetStateAction<Map<string, string> | null>
  >;
}): Vehicles {
  const [vehicles, setVehicles] = React.useState<Vehicles>(() => ({
    approximateIds: new Set(),
    timestamp: 0,
    endedIds: new Set(),
    layoverIds: new Set(),
    markersMapRef: { current: new Map() },
    observedIds: new Set(),
    ghostIds: new Set(),
    placedTramIds: new Set(),
    predictedIds: new Set(),
    reportedAt: new Map(),
    unschedulableIds: new Set(),
    vehicleMap: new Map(),
    vehicleMetaMap: new Map(),
  }));

  const markersMapRef = React.useRef(new Map<string, maplibregl.Marker[]>());
  /** Last tick's ids, so markers for vehicles that have gone can be removed. Rebuilt from each response,
   *  never consulted to interpret one. */
  const drawn = React.useRef(new Set<string>());
  const inFlight = React.useRef(false);
  /** A load asked for mid-flight. Not dropped because the selection-change refresh fires at any moment,
   *  and the answer in progress is for the old pin, so dropping it left that pin's extras on screen a
   *  tick. */
  const queued = React.useRef(false);

  const activeFeedsRef = React.useRef(activeFeeds);
  const routeMapRef = React.useRef(routeMap);
  const selectedRef = React.useRef(selectedVehicleId);
  const takenOverRef = React.useRef(onPinTakenOver);
  React.useEffect(() => {
    activeFeedsRef.current = activeFeeds;
    routeMapRef.current = routeMap;
    selectedRef.current = selectedVehicleId;
    takenOverRef.current = onPinTakenOver;
  }, [activeFeeds, onPinTakenOver, routeMap, selectedVehicleId]);

  const updateRef = React.useRef<(() => Promise<void>) | null>(null);

  React.useEffect(() => {
    if (!routeMap) return;
    let cancelled = false;

    const load = async () => {
      const feeds = activeFeedsRef.current;
      // The layer has unmounted its markers anyway.
      if (feeds.size === 0) return;
      // One request at a time: two overlapping ones can land out of order and leave the older picture
      // standing.
      if (inFlight.current) {
        queued.current = true;
        return;
      }
      inFlight.current = true;
      try {
        // A mode switched off is simply not named; nothing is held, so there's nothing to drop.
        const query = new URLSearchParams({ feeds: [...feeds].join(",") });
        const pin = selectedRef.current;
        if (pin) query.set("pin", pin);
        const response = await fetch(`/api/vehicles?${query}`);
        if (cancelled || !response.ok) return;
        const payload = (await response.json()) as VehicleResponse;

        // Tram estimates ride this batch rather than a clock of their own (see refreshFromVehicleBatch).
        // After a successful parse, so a failed fetch doesn't advance them past the last thing we know.
        refreshFromVehicleBatch();

        const vehicleMap = new Map<string, transit_realtime.IVehiclePosition>();
        const vehicleMetaMap = new Map<string, VehicleMeta>();
        const approximateIds = new Set<string>();
        const observedIds = new Set<string>();
        const layoverIds = new Set<string>();
        const endedIds = new Set<string>();
        const unschedulableIds = new Set<string>();
        const placedTramIds = new Set<string>();
        const predictedIds = new Set<string>();
        const ghostIds = new Set<string>();
        const reportedAt = new Map<string, number>();
        const pairs: [string, string][] = [];

        for (const record of payload.vehicles) {
          const ghost = record.placement.source === "trip";
          const key = ghost ? ghostKey(record.id) : record.id;
          vehicleMap.set(key, toPosition(record));
          vehicleMetaMap.set(key, record.meta);
          // A ghost registers under its bare trip id too: the layer keys off the map key, the
          // last-updated chip off the vehicle id, and for a ghost those differ.
          if (record.placement.source !== "fix") {
            approximateIds.add(key);
            if (ghost) approximateIds.add(record.id);
          }
          // Timetable-derived specifically, which `approximateIds` can't say since it also holds
          // TramTracker estimates. Ghosts are kept separate; see ghostIds.
          if (ghost) ghostIds.add(key);
          else if (record.placement.source === "schedule") predictedIds.add(key);
          if (record.observed) observedIds.add(key);
          if (record.placement.parked) layoverIds.add(key);
          if (record.placement.ended) endedIds.add(key);
          if (record.placement.unschedulable) unschedulableIds.add(key);
          if (record.placement.source === "tracker")
            placedTramIds.add(record.id);
          if (record.reportedAt != null) reportedAt.set(key, record.reportedAt);
          // The server resolves a shape for every vehicle it keys, including the trams and ghosts the
          // GTFS-R feed never carried.
          if (record.tripId && record.meta.shapeId)
            pairs.push([record.tripId, record.meta.shapeId]);
        }

        // Where it was last seen, beside where it is. Only for the selection. Suffixed so the layer
        // mounts a second marker; the id inside stays the real one so a click still resolves it.
        const pinned = payload.pinned;
        // The trip has been taken over: we asked about a ghost by its tripId and got the vehicle now
        // running it (see the pin fallback in app/api/vehicles/route.ts). The ghost will never be
        // emitted again, so the selection must move or the panel freezes on the click-time copy.
        // Re-pointing also re-pins by vehicle id, so a later trip change on that vehicle can't drag the
        // selection elsewhere.
        if (pinned && pin && pinned.id !== pin)
          takenOverRef.current(toPosition(pinned));
        // The pinned vehicle itself, when the slices asked for didn't carry it (its mode is off).
        // Without this the marker is missing, and everything reading the live entry by id (the camera
        // follow, the last-updated chip) falls back to the click-time copy, so the selection freezes.
        if (pinned && !vehicleMap.has(pinned.id)) {
          const ghost = pinned.placement.source === "trip";
          const key = ghost ? ghostKey(pinned.id) : pinned.id;
          if (!vehicleMap.has(key)) {
            vehicleMap.set(key, toPosition(pinned));
            vehicleMetaMap.set(key, pinned.meta);
            if (pinned.placement.source !== "fix") {
              approximateIds.add(key);
              if (ghost) approximateIds.add(pinned.id);
            }
            if (ghost) ghostIds.add(key);
            else if (pinned.placement.source === "schedule")
              predictedIds.add(key);
            if (pinned.observed) observedIds.add(key);
            if (pinned.placement.parked) layoverIds.add(key);
            if (pinned.placement.ended) endedIds.add(key);
            if (pinned.placement.unschedulable) unschedulableIds.add(key);
            if (pinned.reportedAt != null)
              reportedAt.set(key, pinned.reportedAt);
            if (pinned.tripId && pinned.meta.shapeId)
              pairs.push([pinned.tripId, pinned.meta.shapeId]);
          }
        }
        if (pinned?.companion) {
          const companion = pinned.companion;
          const key = `${pinned.id}${
            companion.placement.source === "tracker" ? "~tt" : "~feed"
          }`;
          vehicleMap.set(key, toPosition(companion, pinned));
          vehicleMetaMap.set(key, pinned.meta);
          // Solid when it's a reported fix: this marker exists to show the one measured position. Only a
          // tracker companion is an estimate.
          if (companion.placement.source !== "fix") approximateIds.add(key);
          if (companion.observed) observedIds.add(key);
        }

        // A mounted MapLibre marker is re-projected every frame during a pan, so a stale one is both
        // wrong and expensive.
        for (const id of drawn.current)
          if (!vehicleMap.has(id)) {
            markersMapRef.current.get(id)?.forEach((marker) => marker.remove());
            markersMapRef.current.delete(id);
          }
        drawn.current = new Set(vehicleMap.keys());

        if (pairs.length > 0)
          setTripShapeMap((previous) => {
            const next = new Map(previous ?? []);
            let grew = false;
            for (const [tripId, shapeId] of pairs)
              if (!next.has(tripId)) {
                next.set(tripId, shapeId);
                grew = true;
              }
            return grew ? next : (previous ?? next);
          });

        setVehicles({
          approximateIds,
          timestamp: payload.timestamp,
          endedIds,
          layoverIds,
          markersMapRef,
          observedIds,
          ghostIds,
          placedTramIds,
          predictedIds,
          reportedAt,
          unschedulableIds,
          vehicleMap,
          vehicleMetaMap,
        });
      } catch {
        // Transient fetch/parse errors are ignored: nothing is held between responses, so the next
        // poll simply asks the whole question again.
      } finally {
        inFlight.current = false;
        // Re-run once for whoever was turned away above. Cleared first, so this can't loop on a standing
        // flag.
        if (queued.current) {
          queued.current = false;
          void load();
        }
      }
    };

    updateRef.current = load;
    void load();
    const interval = setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [routeMap, setTripShapeMap]);

  // Refresh at once when modes go from all-off to something visible, or when the selection changes.
  const wasEmpty = React.useRef(activeFeeds.size === 0);
  React.useEffect(() => {
    const empty = activeFeeds.size === 0;
    if (wasEmpty.current && !empty) void updateRef.current?.();
    wasEmpty.current = empty;
  }, [activeFeeds]);
  // Any change of selection, including clearing it: the pinned answer carries extras the browse answer
  // doesn't (the `~feed` last-seen marker), which otherwise stayed up to a poll after deselecting, a
  // vehicle drawn twice with nothing selected. A newly selected vehicle in a hidden mode would also wait
  // a poll.
  const pinSeen = React.useRef(false);
  React.useEffect(() => {
    // Not on mount: the main effect's first load already asks with this pin.
    if (!pinSeen.current) {
      pinSeen.current = true;
      return;
    }
    void updateRef.current?.();
  }, [selectedVehicleId]);

  return vehicles;
}
