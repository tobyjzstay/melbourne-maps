import { CalendarArrowUp } from "lucide-react";
import React from "react";
import { Chip } from "../components/Chip";
import { num } from "../lib/num";
import { ghostKey } from "../hooks/useVehicles";
import { ReportedAtContext, Selected, VehicleContext } from "../map/maps";
import { useNow } from "../hooks/useClock";

// Live "Xm Ys" counter since the selected vehicle last reported its position. Reads the vehicle's live
// entry from VehicleContext itself (keyed the same way as the map/markers), so only THIS chip re-renders
// as the vehicle reports — the info panel that hosts it doesn't. Its own 1s interval ticks the counter
// between reports; the entry's timestamp advancing is the only other thing that re-renders it.
//
// Strictly the VEHICLE's own report, never an estimate drawn over it. A vehicle the merge places from
// the timetable carries the PLACEMENT's freshness as its timestamp (so the marker's age badge doesn't
// count up from a dead fix), which would make this chip read seconds old for something that hasn't
// actually reported in minutes. `reportedAt` is the merge's record of when it last did — it used to be
// read off a second marker mounted under `<id>~feed`, which existed only while the vehicle was selected
// and is no longer drawn at all. A vehicle the feed has never reported has nothing to show and the chip
// is omitted.
export function LastUpdated({
  vehicle,
}: {
  vehicle: NonNullable<Selected["vehicle"]>;
}) {
  const vehicleMap = React.useContext(VehicleContext);
  const reportedAt = React.useContext(ReportedAtContext);
  const bare = vehicle.vehicle?.id ?? vehicle.trip?.tripId ?? "";
  // Ghosts are filed under ghostKey, and a ghost has no fleet number to key by — see useVehicleFollow,
  // where the same mismatch froze the camera.
  const key = vehicleMap.has(bare) ? bare : ghostKey(bare);
  const drawn = vehicleMap.get(key) ?? vehicle;
  // Present only where the position's own timestamp is NOT a vehicle report; where the two agree the
  // marker's timestamp is the report.
  const timestamp = reportedAt.get(key) ?? drawn?.timestamp;
  const tsNum = num(timestamp);

  // Aged against the app clock, not the wall clock: under time travel every position in a snapshot is
  // days old by the real clock, which says something true about the archive and nothing at all about how
  // fresh that position was when it was taken.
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
