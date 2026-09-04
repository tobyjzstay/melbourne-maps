import { CalendarArrowUp } from "lucide-react";
import React from "react";
import { InfoChip } from "../components/InfoChip";
import { num } from "../lib/num";
import { ApproximateVehiclesContext, Selected, VehicleContext } from "../maps";

// Live "Xm Ys" counter since the selected vehicle last reported its position. Reads the vehicle's live
// entry from VehicleContext itself (keyed the same way as the map/markers), so only THIS chip re-renders
// as the vehicle reports — the info panel that hosts it doesn't. Its own 1s interval ticks the counter
// between reports; the entry's timestamp advancing is the only other thing that re-renders it.
//
// Strictly the GTFS-R VEHICLE report, never a TramTracker estimate. A tram the sweep is placing carries
// the estimate's own freshness as its timestamp (so the marker's age badge doesn't count up from a dead
// fix), which would make this chip read seconds old for a tram that hasn't actually reported in minutes.
// The reported entry is kept beside it under `<id>~feed` while the vehicle is selected — which is
// exactly when this renders — so the chip reads that instead. A tram the feed has never reported has
// nothing to show and the chip is omitted.
export function LastUpdated({
  vehicle,
}: {
  vehicle: NonNullable<Selected["vehicle"]>;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  const approximateIds = React.useContext(ApproximateVehiclesContext);
  const key = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? "";
  const drawn = vehicleMap.get(key) ?? vehicle;
  // `approximateIds` marks the entries whose POSITION came from the sweep — their timestamp is the
  // estimate's, not a vehicle report.
  const reported = approximateIds.has(key)
    ? vehicleMap.get(`${key}~feed`)
    : drawn;
  const timestamp = reported?.timestamp;
  const tsNum = num(timestamp);

  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    if (timestamp == null || tsNum === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timestamp, tsNum]);
  if (timestamp == null || tsNum === 0) return null;
  const elapsed = Math.floor(now / 1000 - tsNum);
  if (elapsed <= 0) return null;
  return (
    <InfoChip icon={CalendarArrowUp} title="Last updated">
      {`${Math.floor(elapsed / 60)}m ${elapsed % 60}s`}
    </InfoChip>
  );
}
