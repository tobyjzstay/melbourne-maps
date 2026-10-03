import type { Route } from "@/types/route";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { refreshFromVehicleBatch } from "../lib/live-trams";
import { VEHICLES } from "../constants";
import type { VehicleMeta } from "@/types/vehicle";
import { getTripsByIds } from "../util";

const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;

// Polls /api/gtfs/vehiclepositions on an interval: keeps `vehicleMap` (id → live position) current,
// resolves each vehicle's trip → shape (growing tripShapeMap; `liveShapeIds` = the shapes with a
// vehicle on them right now, pruned each poll — geometry loading + the filter status dot), and prunes
// markers for vehicles that dropped off the feed. Skips the fetch entirely when no mode is visible, and
// refreshes immediately when a mode is switched back on.
export function useVehiclePolling({
  routeMap,
  activeFeeds,
  tripShapeMap,
  setTripShapeMap,
  historyAt = null,
}: {
  activeFeeds: Set<string>;
  /** Debug time travel: an archived instant to read positions FOR, instead of the live feed. Everything
   *  downstream — trip→shape resolution, marker pruning, liveShapeIds — is unchanged; only the URL moves.
   *  See app/hooks/useHistory.ts. */
  historyAt?: number | null;
  routeMap: Map<string, Route> | null;
  setTripShapeMap: React.Dispatch<
    React.SetStateAction<Map<string, string> | null>
  >;
  tripShapeMap: Map<string, string> | null;
}) {
  const [vehicleMap, setVehicleMap] = React.useState<
    Map<string, transit_realtime.IVehiclePosition>
  >(new Map());
  // What the SERVER worked out about each vehicle this poll — route, variant, run length, and a heading
  // for the vehicles the feed gives none for. Keyed exactly as vehicleMap is. It arrives in the same
  // response, so it is never out of step with the positions it describes, and the marker layer reads it
  // instead of deriving the same facts from the shape metadata and geometry (see types/vehicle.ts).
  const [vehicleMetaMap, setVehicleMetaMap] = React.useState<
    Map<string, VehicleMeta>
  >(new Map());
  // Trips we ASKED about and that came back with no shape (or weren't in the static feed at all), as
  // opposed to trips we simply haven't resolved yet. `tripShapeMap` can't express the difference — an
  // absent key means both — and two things need it:
  //
  //  - The icon suffix. "No shape" defaults a tram to the "a" variant marker (see variantSuffix), which
  //    is right for a trip that genuinely doesn't resolve and wrong for one still in flight: at startup
  //    every vehicle is briefly unresolved, so trams flashed "<route>a" for the round-trip it took this
  //    resolution to land.
  //  - This poll. Without it, a trip that can't resolve is re-requested on EVERY poll, forever.
  const [shapelessTripIds, setShapelessTripIds] = React.useState<Set<string>>(
    new Set(),
  );
  const shapelessTripIdsRef = React.useRef(shapelessTripIds);
  React.useEffect(() => {
    shapelessTripIdsRef.current = shapelessTripIds;
  }, [shapelessTripIds]);
  const markersMapRef = React.useRef(new Map<string, maplibregl.Marker[]>());

  // Ref so the poll callback always reads the latest tripShapeMap without being
  // a dependency (avoids restarting the interval on every trip resolution).
  const tripShapeMapRef = React.useRef(tripShapeMap);
  React.useEffect(() => {
    tripShapeMapRef.current = tripShapeMap;
  }, [tripShapeMap]);

  // Ref so the poll can early-out when nothing is visible without restarting the
  // interval on every mode toggle.
  const activeFeedsRef = React.useRef(activeFeeds);
  React.useEffect(() => {
    activeFeedsRef.current = activeFeeds;
  }, [activeFeeds]);
  const updateRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    // Routes only. This also waited on the shape geometry, back when a marker could not be drawn
    // without it — which held the first poll behind the map's own payload for no reason the markers
    // can still point to.
    if (!routeMap) return;

    const update = async () => {
      // All modes/zones unchecked → nothing to show. Skip the fetch and the heavy
      // per-vehicle resolution entirely (the Vehicles layer unmounts its markers).
      if (activeFeedsRef.current.size === 0) return;
      try {
        const response = await fetch(
          historyAt == null
            ? "/api/gtfs/vehiclepositions"
            : `/api/history/vehiclepositions?at=${historyAt}`,
        );
        const feed: transit_realtime.IFeedMessage & {
          resolved?: Record<string, VehicleMeta>;
        } = await response.json();

        // The server's own resolution, keyed as vehicleMap is.
        const resolvedMeta = new Map<string, VehicleMeta>(
          Object.entries(feed.resolved ?? {}),
        );
        setVehicleMetaMap(resolvedMeta);

        // Trip → shape, straight from the snapshot. This used to be a second round-trip per unseen trip
        // (the batch below), which is why a vehicle's route and heading lagged its position by a poll on
        // first sight. The batch stays for the residue the server could not resolve — a live-only trip
        // absent from the static feed — and extinguishes itself for everything else, since those trips
        // are in tripShapeMap before it is consulted.
        const fromServer: [string, string][] = [];
        const unknownTripIds: string[] = [];
        for (const { vehicle } of feed.entity ?? []) {
          const tripId = vehicle?.trip?.tripId;
          if (!tripId) continue;
          const key = vehicle?.vehicle?.id ?? tripId;
          const shapeId = resolvedMeta.get(key)?.shapeId;
          if (shapeId) {
            if (!tripShapeMapRef.current?.has(tripId))
              fromServer.push([tripId, shapeId]);
          } else if (
            !tripShapeMapRef.current?.has(tripId) &&
            !shapelessTripIdsRef.current.has(tripId)
          )
            // The residue: a trip the server could not resolve to a shape, usually a live-only id absent
            // from the static feed. Asked about below so "unresolvable" can be told from "not yet asked".
            unknownTripIds.push(tripId);
        }
        if (fromServer.length > 0)
          setTripShapeMap((prev) => {
            const next = new Map(prev ?? []);
            for (const [tripId, shapeId] of fromServer)
              next.set(tripId, shapeId);
            return next;
          });

        // Batch-resolve the residue via ?trip_id=X,Y,… — the trips the server's own resolution could
        // not place. Rare now (it answers the whole fleet from the static feed), so this is the live-only
        // trip ids and nothing else.
        if (unknownTripIds.length > 0) {
          getTripsByIds(unknownTripIds).then((trips) => {
            const updates: [string, string][] = [];
            for (const trip of trips) {
              if (trip.trip_id && trip.shape_id)
                updates.push([trip.trip_id, trip.shape_id]);
            }
            // Everything we asked about and didn't get a shape for is ANSWERED, not pending: either the
            // trip carries no shape_id or it isn't in the static feed (a live-only trip). Recording that
            // is what lets the icon tell "unresolvable" from "not yet resolved", and stops this asking
            // again on every poll for the rest of the session.
            const answered = new Set(updates.map(([tripId]) => tripId));
            const shapeless = unknownTripIds.filter(
              (tripId) => !answered.has(tripId),
            );
            if (shapeless.length > 0)
              setShapelessTripIds((prev) => {
                const next = new Set(prev);
                for (const tripId of shapeless) next.add(tripId);
                return next;
              });
            if (updates.length === 0) return;
            setTripShapeMap((prev) => {
              const next = new Map(prev ?? []);
              updates.forEach(([tid, sid]) => next.set(tid, sid));
              return next;
            });
          });
        }

        // Tram estimates ride on this batch rather than a clock of their own — see
        // refreshFromVehicleBatch. Fired here, after a successful parse, so a failed fetch doesn't
        // advance the estimates past the last thing we actually know.
        refreshFromVehicleBatch();

        setVehicleMap((prev) => {
          const next = new Map(prev);

          type Entry = {
            cars: string[];
            id: string;
            ts: number;
            vehicle: transit_realtime.IVehiclePosition;
          };
          const entries: Entry[] = [];
          feed.entity?.forEach(({ vehicle }) => {
            if (!vehicle) return;
            const id = vehicle.vehicle?.id ?? vehicle.trip?.tripId;
            if (!id) return;
            // A rail consist's id is its cars joined by "-" (e.g. "1635T-869M-870M"). Take only the metro
            // M/T car numbers — bus/tram/V-Line ids have no such segment, so they never dedup below.
            const cars = id
              .toUpperCase()
              .split("-")
              .filter((s) => /^\d+[MT]$/.test(s));
            entries.push({
              id,
              vehicle,
              cars,
              ts: Number(vehicle.timestamp) || 0,
            });
          });

          // A physical rail car can't be in two consists at once, yet the feed briefly reports both while a
          // unit couples/decouples (e.g. a 3-car "…-869M-870M" and the 6-car it just joined). For each
          // shared car keep only the freshest report — newest timestamp, then the larger consist, then id
          // for stability — and drop (and un-render) any consist superseded on one of its cars.
          const better = (a: Entry, b: Entry) =>
            a.ts !== b.ts
              ? a.ts > b.ts
              : a.cars.length !== b.cars.length
                ? a.cars.length > b.cars.length
                : a.id > b.id;
          const owner = new Map<string, Entry>();
          for (const e of entries)
            for (const c of e.cars) {
              const cur = owner.get(c);
              if (!cur || better(e, cur)) owner.set(c, e);
            }

          const seen = new Set<string>();
          for (const e of entries) {
            if (e.cars.some((c) => owner.get(c) !== e)) continue; // superseded by a fresher consist
            next.set(e.id, e.vehicle);
            seen.add(e.id);
          }
          prev.forEach((_, id) => {
            if (seen.has(id)) return;
            next.delete(id);
            markersMapRef.current.get(id)?.forEach((marker) => marker.remove());
            markersMapRef.current.delete(id);
          });
          return next;
        });
      } catch {
        // transient fetch/parse errors are ignored; next poll retries
      }
    };

    updateRef.current = update;
    update();
    // A past instant does not change, so it is fetched once. Re-running the effect on `historyAt` is
    // what re-fetches when the picker moves.
    if (historyAt != null) return;
    const interval = setInterval(update, UPDATE_INTERVAL);
    return () => clearInterval(interval);
  }, [routeMap, setTripShapeMap, historyAt]);

  // Refresh immediately when zones go from all-off to something visible, so vehicles
  // reappear at once rather than after the next poll tick.
  const wasEmptyRef = React.useRef(activeFeeds.size === 0);
  React.useEffect(() => {
    const nowEmpty = activeFeeds.size === 0;
    if (wasEmptyRef.current && !nowEmpty) updateRef.current?.();
    wasEmptyRef.current = nowEmpty;
  }, [activeFeeds]);

  return { vehicleMap, vehicleMetaMap, markersMapRef, shapelessTripIds };
}
