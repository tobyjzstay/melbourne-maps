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
 * EVERY VEHICLE THE MAP DRAWS, already merged.
 *
 * Replaces three polls on three unsynchronised timers (GTFS-R positions, the TramTracker sweep, the
 * schedule placements — 112 KB a beat between them) and the 265-line useMemo that reconciled them.
 * The precedence now runs once on the server, against ONE snapshot, so which marker a tram gets no
 * longer depends on which of three timers fired last. See app/lib/vehicle-merge.ts.
 *
 * The client's remaining job is to say which slices it wants and draw what comes back. It holds no
 * cursor and accumulates nothing: each response is the whole picture, so a lost one costs a tick of
 * staleness and nothing else. See types/vehicles.ts for why that is worth about 1.9x the bytes.
 */

const POLL_MS = VEHICLES.pollIntervalMs;

export type Vehicles = {
  /** Positions that are DERIVED rather than reported — drawn as the approximations they are. Exactly
   *  the rows no fix placed, which the server states outright. */
  approximateIds: Set<string>;
  /** The run is over. A hide gate, like the two below. */
  endedIds: Set<string>;
  /** A GHOST: a trip GTFS-R predicts with NO vehicle reporting it at all. Nothing is known beyond the
   *  timetable, so it lights no live dot — see vehicleEvidence. */
  ghostIds: Set<string>;
  /** Sitting at a layover — unioned across sources by the server (see VehiclePlacement.parked). */
  layoverIds: Set<string>;
  markersMapRef: React.RefObject<Map<string, maplibregl.Marker[]>>;
  /** A live observation stands behind this position: draw it solid. */
  observedIds: Set<string>;
  /** Trams TramTracker can place right now. Its ABSENCE is what the layer needs — a tram in neither
   *  this set nor a fresh fix is one nothing can locate. */
  placedTramIds: Set<string>;
  /** A NAMED vehicle placed from a prediction rather than from its own fix. The vehicle is known; only
   *  the position is derived. Status.RUNNING when nothing currently corroborates it, LIVE when
   *  something does (`observedIds`). The one evidence class `approximateIds` cannot be told apart from
   *  a TramTracker estimate, which holds both. */
  predictedIds: Set<string>;
  /** When the vehicle behind an estimate last actually reported, for the gates that ask whether it
   *  has gone quiet. */
  reportedAt: Map<string, number>;
  /** Server clock, ms, for the snapshot every position below is FOR. Replaces reading the freshest
   *  timestamp out of the data, which is what the merge used to have to do. */
  timestamp: number;
  /** Nothing can say where this one should be. */
  unschedulableIds: Set<string>;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
  vehicleMetaMap: Map<string, VehicleMeta>;
};

/** A ghost's map key. Prefixed so it cannot collide with a fleet number, and because everything
 *  downstream reads a bare id as rolling stock — a trip id in that slot sent the info panel looking
 *  for the vehicle behind a service that has none. */
export const ghostKey = (id: string) => `sched:${id}`;

/** The merged record as the marker layer still wants it. The layer speaks GTFS-R, and rewriting it to
 *  speak VehicleRecord is a separate change from moving the merge. */
function toPosition(
  record: VehicleRecord | VehicleDynamic,
  identity?: VehicleRecord,
): transit_realtime.IVehiclePosition {
  const meta = identity ?? (record as VehicleRecord);
  const ghost = record.placement.source === "trip";
  return {
    // NO `vehicle` for a ghost: nothing is reporting this trip, so there is no vehicle to name.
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
  /** The pin came back as a DIFFERENT vehicle — something started reporting the trip a ghost stood for,
   *  so the selection has to move with it or the user is left watching an id nothing answers to. See
   *  the call below, and snapshot.byTrip for why the server can answer at all. */
  onPinTakenOver: (vehicle: transit_realtime.IVehiclePosition) => void;
  routeMap: Map<string, Route> | null;
  /** Sent as `pin`: a selected vehicle is drawn with its own mode switched off, and selecting a
   *  search hit for a mode you are not showing has to keep working. */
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
  /** Which ids were on the map last tick, so markers for vehicles that have gone can be removed.
   *  NOT accumulated state: it is rebuilt from each response and never consulted to interpret one. */
  const drawn = React.useRef(new Set<string>());
  const inFlight = React.useRef(false);
  /** A load asked for while one was already running. The selection-change refresh below is the reason
   *  this is not simply dropped: it fires at an arbitrary moment relative to the 15s poll, and if it
   *  lands mid-flight the answer in progress is for the WRONG pin — so dropping it leaves the stale
   *  pin's extras on screen until the next tick. */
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
      // Nothing visible → nothing to ask for. The layer has unmounted its markers anyway.
      if (feeds.size === 0) return;
      // One request at a time: two overlapping ones can land out of order, and the older answer would
      // walk a cursor backwards and force a needless full re-send.
      if (inFlight.current) {
        queued.current = true;
        return;
      }
      inFlight.current = true;
      try {
        // A mode switched off is simply not named. There is nothing to unsubscribe from and nothing
        // held to drop — which is what retired the old version of this: it re-derived each held
        // vehicle's feed from routeMap to decide what to discard, and anything routeMap could not
        // name was kept forever, under no slice the server would ever report it missing from.
        const query = new URLSearchParams({ feeds: [...feeds].join(",") });
        const pin = selectedRef.current;
        if (pin) query.set("pin", pin);
        const response = await fetch(`/api/vehicles?${query}`);
        if (cancelled || !response.ok) return;
        const payload = (await response.json()) as VehicleResponse;

        // Tram estimates ride on this batch rather than a clock of their own — see
        // refreshFromVehicleBatch. After a successful parse, so a failed fetch doesn't advance them
        // past the last thing we actually know.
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
          // The derived position is the claim the marker makes, so it is the KEY that is approximate.
          // A ghost registers under its bare trip id too: the layer keys off the map key while the
          // last-updated chip keys off the vehicle id, and for a ghost those differ.
          if (record.placement.source !== "fix") {
            approximateIds.add(key);
            if (ghost) approximateIds.add(record.id);
          }
          // Derived from the TIMETABLE specifically, which `approximateIds` cannot say: it also holds
          // the TramTracker estimates, and those are a sighting. Ghosts are kept separate because the
          // question they answer is different — see ghostIds.
          if (ghost) ghostIds.add(key);
          else if (record.placement.source === "schedule") predictedIds.add(key);
          if (record.observed) observedIds.add(key);
          if (record.placement.parked) layoverIds.add(key);
          if (record.placement.ended) endedIds.add(key);
          if (record.placement.unschedulable) unschedulableIds.add(key);
          if (record.placement.source === "tracker")
            placedTramIds.add(record.id);
          if (record.reportedAt != null) reportedAt.set(key, record.reportedAt);
          // Trip → shape straight from the snapshot. The server resolves one for every vehicle it
          // keys, INCLUDING the trams and ghosts the GTFS-R feed never carried — which is exactly the
          // case the old batch-resolve could never see.
          if (record.tripId && record.meta.shapeId)
            pairs.push([record.tripId, record.meta.shapeId]);
        }

        // WHERE IT WAS LAST SEEN, beside where it is. Only for the selection: browsing shows the one
        // position the merge picked, and opening a vehicle is what asks the second question. Suffixed
        // so the layer mounts a second marker; the id inside stays the real one so a click still
        // resolves it.
        const pinned = payload.pinned;
        // THE TRIP HAS BEEN TAKEN OVER. We asked about a ghost by its tripId and were answered with the
        // vehicle now running it (see the pin fallback in app/api/vehicles/route.ts). Moving the
        // selection onto it is the whole point: the ghost will never be emitted again, so leaving the
        // selection on the trip id would freeze the panel on the copy captured at click time and leave
        // the map with no marker for it. Re-pointing also re-pins — the next request asks by the
        // VEHICLE's id, so a later trip change on that vehicle cannot drag the selection somewhere else.
        if (pinned && pin && pinned.id !== pin)
          takenOverRef.current(toPosition(pinned));
        // THE PINNED VEHICLE ITSELF, when the slices asked for did not carry it. That is the whole
        // reason `pin` exists — a selected vehicle stays drawn with its own mode switched off — but it
        // was only ever mounted when it also happened to be in `vehicles`. Without this its marker is
        // missing from the map, and everything that reads the live entry by id (the camera follow, the
        // last-updated chip) silently falls back to the copy captured when it was clicked, so the
        // selection freezes where it was rather than tracking.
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
          // SOLID when it is a reported fix: ghosting means "derived", and this marker exists to show
          // the one position that was actually measured. Only a tracker companion is an estimate and
          // ghosts like any other.
          if (companion.placement.source !== "fix") approximateIds.add(key);
          if (companion.observed) observedIds.add(key);
        }

        // Markers for vehicles no longer in the answer. A mounted MapLibre marker is re-projected
        // every frame during a pan, so one left behind for a vehicle that has finished its run is
        // both wrong and expensive.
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
        // transient fetch/parse errors are ignored; the cursor is unchanged, so the next poll asks
        // the identical question and gets the identical answer.
      } finally {
        inFlight.current = false;
        // Re-run ONCE for whoever was turned away above. Cleared first, so the re-run's own callers
        // queue afresh rather than this looping on a standing flag.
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

  // Refresh at once when modes go from all-off to something visible, or when the selection changes —
  // the pin is part of the request, so a newly selected vehicle in a hidden mode would otherwise wait
  // a whole poll to appear.
  const wasEmpty = React.useRef(activeFeeds.size === 0);
  React.useEffect(() => {
    const empty = activeFeeds.size === 0;
    if (wasEmpty.current && !empty) void updateRef.current?.();
    wasEmpty.current = empty;
  }, [activeFeeds]);
  // ANY change of selection, including CLEARING it. This used to be `if (selectedVehicleId)`, written
  // for the arriving half — a newly selected vehicle in a hidden mode would otherwise wait a whole poll
  // to appear — which meant deselecting fired this effect and did nothing. The pin is part of the
  // request, and the pinned answer carries extras the browse answer does not (the `~feed` last-seen
  // marker), so without a refresh those stayed on the map for up to a poll after the selection they
  // belonged to had gone: a vehicle drawn twice with nothing selected.
  const pinSeen = React.useRef(false);
  React.useEffect(() => {
    // Not on mount — the main effect's own first load already asks with this pin.
    if (!pinSeen.current) {
      pinSeen.current = true;
      return;
    }
    void updateRef.current?.();
  }, [selectedVehicleId]);

  return vehicles;
}
