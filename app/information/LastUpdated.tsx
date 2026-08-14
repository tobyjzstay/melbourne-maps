import { CalendarArrowUp } from "lucide-react";
import React from "react";
import { InfoChip } from "../components/InfoChip";
import { num } from "../lib/num";
import { Selected, VehicleContext } from "../maps";

// Live "Xm Ys" counter since the selected vehicle last reported its position. Reads the vehicle's live
// entry from VehicleContext itself (keyed the same way as the map/markers), so only THIS chip re-renders
// as the vehicle reports — the info panel that hosts it doesn't. Its own 1s interval ticks the counter
// between reports; the entry's timestamp advancing is the only other thing that re-renders it.
export function LastUpdated({
  vehicle,
}: {
  vehicle: NonNullable<Selected["vehicle"]>;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  const live =
    vehicleMap.get(vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? "") ??
    vehicle;
  const timestamp = live.timestamp;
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
