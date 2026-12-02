import { ShapeKind } from "@/types/shape";
import { StopDeparture } from "@/types/departures";
import { Direction, Trip } from "@/types/gtfs";
import React from "react";
import {
  MapContext,
  Selected,
  SelectedContext,
  VehicleContext,
} from "../map/maps";

// Key for matching a TramTracker destination to a GTFS headsign: "Flinders Street Station" (GTFS) and
// "Flinders Street" (TramTracker) collapse to the same key.
const headsignKey = (s: string | null | undefined): string =>
  (s ?? "")
    .toLowerCase()
    .replace(/railway station/g, "")
    .replace(/station/g, "")
    .replace(/[^a-z0-9]/g, "");

// Departures-board selection, shared by the stop and station panels.
//  • tripVehicleId: trip_id → live vehicle id, so a row's accessibility matches the vehicle a click opens
//    (arrivals are terminus rows with no vehicleRef, but often match a live vehicle by trip).
//  • onSelectDeparture: jump to the live vehicle running the row, else select its trip's stopping
//    pattern, else (an untracked TramTracker row) open a card built from the prediction.
export function useSelectDeparture() {
  const { tripShapeMap, shapeDetails } = React.useContext(MapContext);
  // Its own context because it churns every poll: keeping it off MapContext lets the info panel hosting
  // the boards stay memoised. See VehicleContext in app/map/maps.tsx.
  const vehicleMap = React.useContext(VehicleContext);
  const { setSelected } = React.useContext(SelectedContext);

  const vehicleByTrip = React.useMemo(() => {
    const m = new Map<string, NonNullable<Selected["vehicle"]>>();
    vehicleMap?.forEach((v) => {
      const tid = v.trip?.tripId;
      if (tid) m.set(tid, v);
    });
    return m;
  }, [vehicleMap]);

  // route_id → a representative { trip_id, shape_id, direction }: the main shape, then the most-served
  // pattern. Keyed `route:direction`, `route|hs:<dest>` and bare `route`: TramTracker rows carry no
  // direction_id, and without the headsign key an outbound prediction fell back to the main (usually
  // inbound) pattern.
  const routeRep = React.useMemo(() => {
    const best = new Map<
      string,
      { direction: number; score: number; shape_id: string; trip_id: string }
    >();
    shapeDetails?.forEach((meta, shapeId) => {
      if (!meta.routeId || !meta.tripId) return;
      const score = (meta.kind === ShapeKind.Default ? 1e6 : 0) + (meta.trips ?? 0);
      for (const key of [
        `${meta.routeId}:${meta.direction}`,
        `${meta.routeId}|hs:${headsignKey(meta.headsign)}`,
        meta.routeId,
      ]) {
        const cur = best.get(key);
        if (!cur || score > cur.score)
          best.set(key, {
            trip_id: meta.tripId,
            shape_id: shapeId,
            direction: meta.direction,
            score,
          });
      }
    });
    return best;
  }, [shapeDetails]);

  const tripVehicleId = React.useMemo(() => {
    const m = new Map<string, string>();
    vehicleByTrip.forEach((v, tid) => {
      if (v.vehicle?.id) m.set(tid, v.vehicle.id);
    });
    return m;
  }, [vehicleByTrip]);

  const onSelectDeparture = React.useCallback(
    (d: StopDeparture) => {
      // The service the user clicked, passed alongside any pinned vehicle so the panel describes it
      // rather than the vehicle's current run (a tram may still be finishing an inbound trip before this
      // 9:59 outbound). A TramTracker row has no trip, so it gets the representative pattern: by
      // direction, else destination ↔ headsign, else the route default.
      let clickedTrip: Trip | undefined;
      if (d.tripId) {
        clickedTrip = {
          trip_id: d.tripId,
          route_id: d.routeId as Trip["route_id"],
          shape_id: d.shapeId ?? tripShapeMap?.get(d.tripId),
          trip_headsign: d.destination,
          direction_id: (d.directionId ?? undefined) as Direction | undefined,
          service_id: "",
        };
      } else {
        const rep = d.routeId
          ? ((d.directionId != null
              ? routeRep.get(`${d.routeId}:${d.directionId}`)
              : undefined) ??
            routeRep.get(`${d.routeId}|hs:${headsignKey(d.destination)}`) ??
            routeRep.get(d.routeId))
          : undefined;
        clickedTrip = rep && {
          trip_id: rep.trip_id,
          route_id: d.routeId as Trip["route_id"],
          shape_id: rep.shape_id,
          trip_headsign: d.destination,
          direction_id: (d.directionId ?? rep.direction) as
            Direction | undefined,
          service_id: "",
        };
      }

      const vehicleKey =
        d.vehicleRef ?? (d.vehicleNo != null ? String(d.vehicleNo) : null);
      if (vehicleKey) {
        const byNo = vehicleMap?.get(vehicleKey);
        if (byNo) {
          // Pin the live vehicle. A GTFS row shows the clicked trip. A TramTracker row (no GTFS trip)
          // omits `trip`, so the panel shows the vehicle's own trip: the representative pattern can be
          // any trip of the day, with times that contradict the live ones.
          //
          // Unless the row is for a different route than the vehicle is on: tram 5002, running route 1
          // with a "1d" queued, opened that row as "6d" with route 6's timeline. There the representative
          // pattern (drawn untimed) is the honest fallback.
          const differentRoute =
            !!d.routeId &&
            !!byNo.trip?.routeId &&
            byNo.trip.routeId !== d.routeId;
          setSelected(
            d.tripId || (differentRoute && clickedTrip)
              ? { vehicle: byNo, trip: clickedTrip, departure: d }
              : { vehicle: byNo, departure: d },
          );
          return;
        }
      }
      const v = vehicleByTrip.get(d.tripId);
      if (v) {
        setSelected(
          clickedTrip
            ? { vehicle: v, trip: clickedTrip, departure: d }
            : { vehicle: v },
        );
        return;
      }
      // No live vehicle: a TramTracker row still opens a card from the prediction and highlights the
      // route via its representative pattern.
      if (!d.tripId) {
        if (!vehicleKey) return;
        setSelected(
          clickedTrip ? { departure: d, trip: clickedTrip } : { departure: d },
        );
        return;
      }
      // A scheduled row with no running vehicle. The departure carries the service date, so the timeline
      // shows this trip's own per-stop schedule.
      setSelected({ trip: clickedTrip as Trip, departure: d });
    },
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap, routeRep],
  );

  return { tripVehicleId, onSelectDeparture };
}
