import { Route, Shape } from "@/types/gtfs";
import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { refreshFromVehicleBatch } from "./lib/live-trams";
import { VEHICLES } from "./constants";
import { getTripsByIds } from "./util";

const UPDATE_INTERVAL = VEHICLES.pollIntervalMs;

// Polls /api/gtfs/vehiclepositions on an interval: keeps `vehicleMap` (id → live position) current,
// resolves each vehicle's trip → shape (growing tripShapeMap; `liveShapeIds` = the shapes with a
// vehicle on them right now, pruned each poll — geometry loading + the filter status dot), and prunes
// markers for vehicles that dropped off the feed. Skips the fetch entirely when no mode is visible, and
// refreshes immediately when a mode is switched back on.
export function useVehiclePolling({
  routeMap,
  shapesMap,
  activeFeeds,
  tripShapeMap,
  setTripShapeMap,
  setLiveShapeIds,
}: {
  routeMap: Map<string, Route> | null;
  shapesMap: Map<string, Shape[]> | null;
  activeFeeds: Set<string>;
  tripShapeMap: Map<string, string> | null;
  setTripShapeMap: React.Dispatch<
    React.SetStateAction<Map<string, string> | null>
  >;
  setLiveShapeIds: React.Dispatch<React.SetStateAction<Set<string>>>;
}) {
  const [vehicleMap, setVehicleMap] = React.useState<
    Map<string, transit_realtime.IVehiclePosition>
  >(new Map());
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
    if (!routeMap || !shapesMap) return;

    const update = async () => {
      // All modes/zones unchecked → nothing to show. Skip the fetch and the heavy
      // per-vehicle resolution entirely (the Vehicles layer unmounts its markers).
      if (activeFeedsRef.current.size === 0) return;
      try {
        const response = await fetch("/api/gtfs/vehiclepositions");
        const feed: transit_realtime.IFeedMessage = await response.json();

        const currentShapeIds = new Set<string>();
        const unknownTripIds: string[] = [];
        feed.entity?.forEach(({ vehicle }) => {
          if (!vehicle) return;
          const tripId = vehicle.trip?.tripId;
          if (!tripId) return;
          const shapeId = tripShapeMapRef.current?.get(tripId);
          if (shapeId) currentShapeIds.add(shapeId);
          else if (!tripShapeMapRef.current?.has(tripId))
            unknownTripIds.push(tripId);
        });

        // Shapes with a vehicle on them RIGHT NOW — pruned each poll (not cumulative), so the filter's
        // status dot drops from a live dot back to a "running" ring once a variant's last vehicle leaves.
        // Keep the previous Set when membership is unchanged so a position-only poll doesn't re-render
        // consumers (the geometry loader in useSelection, the filter dots).
        // Tram estimates ride on this batch rather than a clock of their own — see
        // refreshFromVehicleBatch. Fired here, after a successful parse, so a failed fetch doesn't
        // advance the estimates past the last thing we actually know.
        refreshFromVehicleBatch();

        setLiveShapeIds((prev) => {
          if (
            prev.size === currentShapeIds.size &&
            [...currentShapeIds].every((id) => prev.has(id))
          )
            return prev;
          return currentShapeIds;
        });

        // Batch-resolve any trip_ids not yet in the cache via ?trip_id=X,Y,... Newly-resolved shapes
        // enter liveShapeIds on the next poll's recompute above (a one-poll delay for a brand-new trip).
        if (unknownTripIds.length > 0) {
          getTripsByIds(unknownTripIds).then((trips) => {
            const updates: [string, string][] = [];
            for (const trip of trips) {
              if (trip.trip_id && trip.shape_id)
                updates.push([trip.trip_id, trip.shape_id]);
            }
            if (updates.length === 0) return;
            setTripShapeMap((prev) => {
              const next = new Map(prev ?? []);
              updates.forEach(([tid, sid]) => next.set(tid, sid));
              return next;
            });
          });
        }

        setVehicleMap((prev) => {
          const next = new Map(prev);

          type Entry = {
            id: string;
            vehicle: transit_realtime.IVehiclePosition;
            cars: string[];
            ts: number;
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
    const interval = setInterval(update, UPDATE_INTERVAL);
    return () => clearInterval(interval);
  }, [routeMap, shapesMap, setTripShapeMap, setLiveShapeIds]);

  // Refresh immediately when zones go from all-off to something visible, so vehicles
  // reappear at once rather than after the next poll tick.
  const wasEmptyRef = React.useRef(activeFeeds.size === 0);
  React.useEffect(() => {
    const nowEmpty = activeFeeds.size === 0;
    if (wasEmptyRef.current && !nowEmpty) updateRef.current?.();
    wasEmptyRef.current = nowEmpty;
  }, [activeFeeds]);

  return { vehicleMap, markersMapRef };
}
