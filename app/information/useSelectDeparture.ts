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

// Normalise a headsign/destination for matching a TramTracker prediction's destination to a GTFS
// direction's headsign — lowercased, "(railway) station" dropped, non-alphanumerics stripped, so
// "Flinders Street Station" (GTFS) and "Flinders Street" (TramTracker) collapse to the same key.
const normDest = (s: string | null | undefined): string =>
  (s ?? "")
    .toLowerCase()
    .replace(/railway station/g, "")
    .replace(/station/g, "")
    .replace(/[^a-z0-9]/g, "");

// Shared departures-board selection logic, used by both the single-stop panel (Information) and the
// station panel (StationInformation). Returns:
//  • tripVehicleId — trip_id → live vehicle id, so a row's accessibility matches the vehicle a click
//    opens (arrivals are terminus rows with no vehicleRef but often match a live vehicle by trip).
//  • onSelectDeparture — click a row: jump to the live vehicle running it, else select its trip's
//    stopping pattern, else (an untracked TramTracker row) open a card built from the prediction.
export function useSelectDeparture() {
  const { tripShapeMap, shapeDetails } = React.useContext(MapContext);
  // Live vehicles from their own context (churns every poll) — this hook is called by the departures
  // boards, which are meant to re-render each poll; keeping it off MapContext is what lets the info
  // panel that hosts those boards stay memoised. See VehicleContext in app/map/maps.tsx.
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
  // pattern. Keyed three ways so an untracked TramTracker row (no GTFS trip/shape) still resolves to
  // the RIGHT pattern: `route:direction` (when the source gives one), `route|hs:<dest>` (matching the
  // prediction's destination to a direction's headsign — TramTracker rows carry no direction_id), and
  // bare `route` as a last resort. Without the headsign key, an outbound prediction would fall back to
  // the route's overall main pattern — usually the inbound one — and show the wrong direction/shape.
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
        `${meta.routeId}|hs:${normDest(meta.headsign)}`,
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
      // The trip/pattern the user actually clicked. Passed alongside any live vehicle we pin to, so
      // the panel's title/subtitle/direction/timeline describe the CLICKED service — not the vehicle's
      // current run. A tram often still has a trip to finish before starting this one (e.g. clicking a
      // 9:59 outbound departure on a tram still inbound), and the vehicle carries only its current trip.
      // For a GTFS row that's the row's own trip (its shape_id is on the board); for a dummy TramTracker
      // row (no trip) it's the representative pattern, resolved by direction when known, else by matching
      // the prediction's destination to a direction's headsign (TramTracker rows carry no direction_id),
      // else the route default — keeping shape/stops/direction consistent with the destination shown.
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
            routeRep.get(`${d.routeId}|hs:${normDest(d.destination)}`) ??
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
          // Pin the live vehicle (marker + focus + fleet). For a GTFS row, show the clicked trip. For a
          // dummy TramTracker row (no GTFS trip — e.g. a full-route live run whose journey has no
          // matching schedule, only a short-working), show the VEHICLE's OWN trip instead of the route's
          // representative pattern: the representative can be any trip of the day (often the wrong time),
          // giving a schedule that mismatches the vehicle's live times. Omitting `trip` makes the panel
          // fall back to the vehicle's current trip — the same timeline as clicking the vehicle.
          //
          // ...UNLESS the row is for a different ROUTE than the one the vehicle is on. Then the
          // vehicle's own trip is not this service by any reading, and falling back to it describes
          // the wrong journey while the row's headboard letter is still applied to the panel: tram
          // 5002, running route 1 with a "1d" to Holmes & Moreland Rds queued behind it, opened that
          // row as "6d" with route 6's timeline — a route it was neither on nor going to be. Works
          // along Moreland Rd make that sequence ordinary for this tram: 6a, then 1, then 1d, then 6.
          //
          // The representative pattern is the honest fallback there, the same one an untracked
          // TramTracker row gets: the right route, the right direction, and no claim about times (see
          // the rep-pattern fallback the panel already draws untimed).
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
      // No live vehicle. A dummy TramTracker row (no GTFS trip) still opens a card from the prediction
      // and highlights the route via its representative pattern; the departure drives the dummy card.
      if (!d.tripId) {
        if (!vehicleKey) return;
        setSelected(
          clickedTrip ? { departure: d, trip: clickedTrip } : { departure: d },
        );
        return;
      }
      // A scheduled row with no running vehicle: select its trip. The departure carries the service
      // date so the timeline shows this trip's real per-stop schedule (a known trip, unlike a variant).
      setSelected({ trip: clickedTrip as Trip, departure: d });
    },
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap, routeRep],
  );

  return { tripVehicleId, onSelectDeparture };
}
