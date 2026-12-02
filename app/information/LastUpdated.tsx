import { CalendarArrowUp } from "lucide-react";
import React from "react";
import { Chip } from "../components/Chip";
import { num } from "../lib/num";
import { ghostKey } from "../hooks/useVehicles";
import { ReportedAtContext, Selected, VehicleContext } from "../map/maps";
import { useNow } from "../hooks/useClock";

// Live "Xm Ys" since the selected vehicle last reported. Reads its own VehicleContext entry, so only
// this chip re-renders as the vehicle reports, not the hosting panel.
//
// Strictly the vehicle's own report: a timetable-placed vehicle carries the placement's freshness as its
// timestamp (so the marker's age badge doesn't count up from a dead fix), which would read seconds old
// for something silent for minutes. `reportedAt` is when it last reported; with none the chip is
// omitted.
export function LastUpdated({
  vehicle,
}: {
  vehicle: NonNullable<Selected["vehicle"]>;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  const reportedAt = React.useContext(ReportedAtContext);
  const bare = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? "";
  // Ghosts are filed under ghostKey, having no fleet number (see useVehicleFollow).
  const key = vehicleMap.has(bare) ? bare : ghostKey(bare);
  const drawn = vehicleMap.get(key) ?? vehicle;
  // Present only where the position's timestamp isn't a vehicle report.
  const timestamp = reportedAt.get(key) ?? drawn?.timestamp;
  const tsNum = num(timestamp);

  // The app clock, not the wall clock: under time travel every archived position is days old by the real
  // clock, which says nothing about how fresh it was when taken.
  const now = useNow(1000);
  if (timestamp == null || tsNum === 0) return null;
  const elapsed = Math.floor(now / 1000 - tsNum);
  if (elapsed <= 0) return null;
  return (
    <Chip icon={CalendarArrowUp} title="Last updated">
      {`${Math.floor(elapsed / 60)}m ${elapsed % 60}s`}
    </Chip>
  );
}
