import { StopDeparture } from "@/types/departures";
import { Direction, Trip } from "@/types/gtfs";
import React from "react";
import { MapContext, Selected, SelectedContext } from "../maps";

// Shared departures-board selection logic, used by both the single-stop panel (Information) and the
// station-cluster panel (StationInformation). Returns:
//  • tripVehicleId — trip_id → live vehicle id, so a row's accessibility matches the vehicle a click
//    opens (arrivals are terminus rows with no vehicleRef but often match a live vehicle by trip).
//  • onSelectDeparture — click a row: jump to the live vehicle running it, else select its trip's
//    stopping pattern, else (an untracked TramTracker row) open a card built from the prediction.
export function useSelectDeparture() {
  const { vehicleMap, tripShapeMap, shapeMetaMap } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const vehicleByTrip = React.useMemo(() => {
    const m = new Map<string, NonNullable<Selected["vehicle"]>>();
    vehicleMap?.forEach((v) => {
      const tid = v.trip?.tripId;
      if (tid) m.set(tid, v);
    });
    return m;
  }, [vehicleMap]);

  // route_id (and route_id:direction) → a representative { trip_id, shape_id }: the main shape, then
  // the most-served pattern. Lets an untracked TramTracker row (no GTFS trip/shape) still highlight
  // its route by falling back to that route's representative pattern — same idea as routeRepTrip.
  const routeRep = React.useMemo(() => {
    const best = new Map<string, { trip_id: string; shape_id: string; score: number }>();
    shapeMetaMap?.forEach((meta, shapeId) => {
      if (!meta.route_id || !meta.trip_id) return;
      const score = (meta.kind === "main" ? 1e6 : 0) + (meta.trips ?? 0);
      for (const key of [`${meta.route_id}:${meta.direction}`, meta.route_id]) {
        const cur = best.get(key);
        if (!cur || score > cur.score) best.set(key, { trip_id: meta.trip_id, shape_id: shapeId, score });
      }
    });
    return best;
  }, [shapeMetaMap]);

  const tripVehicleId = React.useMemo(() => {
    const m = new Map<string, string>();
    vehicleByTrip.forEach((v, tid) => {
      if (v.vehicle?.id) m.set(tid, v.vehicle.id);
    });
    return m;
  }, [vehicleByTrip]);

  const onSelectDeparture = React.useCallback(
    (d: StopDeparture) => {
      const vehicleKey = d.vehicleRef ?? (d.vehicleNo != null ? String(d.vehicleNo) : null);
      if (vehicleKey) {
        const byNo = vehicleMap?.get(vehicleKey);
        if (byNo) {
          setSelected({ vehicle: byNo });
          return;
        }
      }
      const v = vehicleByTrip.get(d.tripId);
      if (v) {
        setSelected({ vehicle: v });
        return;
      }
      // No live vehicle and no GTFS trip (a TramTracker row for an untracked tram): open a card built
      // from the prediction (the "dummy" vehicle). It has no trip/shape, but it does carry a route_id
      // + direction, so also highlight the route via its representative pattern — as if the row had
      // been selected as a route with no vehicle. The departure still drives the dummy-vehicle card.
      if (!d.tripId) {
        if (!vehicleKey) return;
        const rep = d.routeId ? (routeRep.get(`${d.routeId}:${d.directionId}`) ?? routeRep.get(d.routeId)) : undefined;
        const routeTrip: Trip | undefined = rep && {
          trip_id: rep.trip_id,
          route_id: d.routeId as Trip["route_id"],
          shape_id: rep.shape_id,
          trip_headsign: d.destination,
          direction_id: (d.directionId ?? undefined) as Direction | undefined,
          service_id: "",
        };
        setSelected(routeTrip ? { departure: d, trip: routeTrip } : { departure: d });
        return;
      }
      const selectedTrip: Trip = {
        trip_id: d.tripId,
        route_id: d.routeId as Trip["route_id"],
        shape_id: tripShapeMap?.get(d.tripId),
        trip_headsign: d.destination,
        direction_id: (d.directionId ?? undefined) as Direction | undefined,
        service_id: "",
      };
      setSelected({ trip: selectedTrip });
    },
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap, routeRep],
  );

  return { tripVehicleId, onSelectDeparture };
}
