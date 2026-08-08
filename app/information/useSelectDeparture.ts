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
  const { vehicleMap, tripShapeMap } = React.useContext(MapContext);
  const { setSelected } = React.useContext(SelectedContext);

  const vehicleByTrip = React.useMemo(() => {
    const m = new Map<string, NonNullable<Selected["vehicle"]>>();
    vehicleMap?.forEach((v) => {
      const tid = v.trip?.tripId;
      if (tid) m.set(tid, v);
    });
    return m;
  }, [vehicleMap]);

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
      // No live vehicle and no GTFS trip (a TramTracker row for an untracked tram): open a card
      // built from the prediction itself rather than doing nothing.
      if (!d.tripId) {
        if (vehicleKey) setSelected({ departure: d });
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
    [vehicleByTrip, vehicleMap, setSelected, tripShapeMap],
  );

  return { tripVehicleId, onSelectDeparture };
}
