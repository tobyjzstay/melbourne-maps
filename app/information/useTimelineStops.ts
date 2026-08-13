import { Stop, StopTime } from "@/types/gtfs";
import { RunPattern } from "@/types/runpattern";
import React from "react";
import {
  getSkipsForTrip,
  getStopTimesForTrip,
  getVariantStops,
  TripSkip,
} from "../util";
import { gtfsLocalToUtcIso } from "../lib/gtfs";
import { stopPosition } from "./format";
import { TimelineStop } from "./types";

// Build the merged stop timeline for the selected trip/route: GTFS stops as the base (map
// positions + local scheduled times), overlaid with the live estimates — PTV run pattern,
// GTFS-R TripUpdate delays, and TramTracker predictions. Handles fetching the GTFS stop_times
// for `gtfsTripId` and falls back to PTV-only stops until they load.
export function useTimelineStops({
  gtfsTripId,
  variantShapeIds,
  pattern,
  tripStopDelays,
  tramTrackerByStop,
  stopMap,
  serviceDate,
}: {
  gtfsTripId: string | undefined;
  // When a MERGED variant is selected, the union of its group's stops (all patterns) drives the
  // timeline instead of one trip — so every stop shows as served, not an express member's skips greyed.
  variantShapeIds?: string[];
  pattern: RunPattern | null;
  tripStopDelays: { stopSequence: number; delay: number | null }[];
  tramTrackerByStop: Map<string, string>;
  stopMap: Map<string, Stop> | null | undefined;
  // Only live vehicles supply a service date; without one, GTFS times aren't anchored to a
  // day, so static route/variant selections get no past/current/next highlighting.
  serviceDate: string | null;
}): { timelineStops: TimelineStop[]; hasTimes: boolean; loading: boolean } {
  // Fetch the trip's GTFS scheduled stops + the stations it passes without stopping (express runs)
  // together, on demand.
  const [gtfsData, setGtfsData] = React.useState<StopTime[] | null>(null);
  const [skips, setSkips] = React.useState<TripSkip[]>([]);
  const [loading, setLoading] = React.useState(false);
  // Stable dep + fetch param for the merged case.
  const variantKey = variantShapeIds?.length ? variantShapeIds.join(",") : "";
  React.useEffect(() => {
    let cancelled = false;
    // Merged variant: fetch the union of the group's served stops (no skips — they're all served).
    if (variantKey) {
      setLoading(true);
      setSkips([]);
      getVariantStops(variantKey.split(","))
        .then((d) => {
          if (!cancelled) {
            setGtfsData(d);
            setLoading(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setGtfsData(null);
            setLoading(false);
          }
        });
      return () => {
        cancelled = true;
      };
    }
    if (!gtfsTripId) {
      setGtfsData(null);
      setSkips([]);
      return;
    }
    setLoading(true);
    getStopTimesForTrip(gtfsTripId)
      .then((d) => {
        if (!cancelled) {
          setGtfsData(d);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setGtfsData(null);
          setLoading(false);
        }
      });
    getSkipsForTrip(gtfsTripId)
      .then((s) => {
        if (!cancelled) setSkips(s);
      })
      .catch(() => {
        if (!cancelled) setSkips([]);
      });
    return () => {
      cancelled = true;
    };
  }, [gtfsTripId, variantKey]);

  // "now" (ticked) so the estimate gate below re-evaluates as time passes without a Date.now() in render.
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  // PTV stops sorted by departure sequence, used for the estimated-time overlay.
  const ptvSorted = React.useMemo(
    () => [...(pattern?.stops ?? [])].sort((a, b) => a.sequence - b.sequence),
    [pattern],
  );

  const timelineStops: TimelineStop[] = React.useMemo(() => {
    const gtfsSorted: StopTime[] = [...(gtfsData ?? [])].sort(
      (a, b) => a.stop_sequence - b.stop_sequence,
    );
    let rows: TimelineStop[];
    if (gtfsSorted.length === 0) {
      // GTFS not loaded yet — show PTV-only stops so something appears immediately.
      rows = ptvSorted.map((ps, i): TimelineStop => ({
        key: `ptv-${i}`,
        name: ps.stopName,
        scheduled: ps.scheduled,
        estimated: ps.estimated,
        estimatedTt: null,
        estimatedPtv: ps.estimated,
        utcAnchor: ps.scheduled,
        position: null,
        wheelchairBoarding: null, // PTV-only stops carry no GTFS accessibility
      }));
    } else {
      // Applicable delay for a stop = the last TripUpdate at or before its sequence
      // (GTFS-RT propagates a delay forward until the next update). Sorted once here.
      const sortedDelays = [...tripStopDelays].sort(
        (a, b) => a.stopSequence - b.stopSequence,
      );
      const delayForSeq = (seq: number): number | null => {
        let applicable: (typeof sortedDelays)[number] | null = null;
        for (const u of sortedDelays) {
          if (u.stopSequence <= seq) applicable = u;
          else break;
        }
        return applicable?.delay ?? null;
      };

      rows = gtfsSorted.map((st, i): TimelineStop => {
        const s = stopMap?.get(st.stop_id ?? "");
        const ptv = ptvSorted[i];
        const gtfsTime = st.departure_time ?? st.arrival_time ?? null;
        // Normalise scheduled to a UTC ISO string (prefer PTV's, else derive from the GTFS local
        // time + service date) so it matches `estimated`'s format. Only meaningful for live runs
        // (serviceDate present) — a static trip's schedule would be misleading without a date.
        const scheduledUtc =
          ptv?.scheduled ??
          (serviceDate && gtfsTime
            ? gtfsLocalToUtcIso(serviceDate, gtfsTime)
            : null);
        // Two live sources, shown side by side: TramTracker (trams' default, keyed by
        // stop_id) and PTV (run pattern, else GTFS-R TripUpdates delay on the schedule).
        const delay = delayForSeq(st.stop_sequence);
        const estimatedTt = tramTrackerByStop.get(st.stop_id ?? "") ?? null;
        const estimatedPtv =
          ptv?.estimated ??
          (scheduledUtc && delay != null
            ? new Date(
                new Date(scheduledUtc).getTime() + delay * 1000,
              ).toISOString()
            : null);
        // Primary (progress tracking): TramTracker preferred, else PTV.
        const estimated = estimatedTt ?? estimatedPtv;
        return {
          key: `${st.stop_id}-${st.stop_sequence}`,
          name: s?.stop_name ?? st.stop_id ?? "",
          scheduled: scheduledUtc,
          estimated,
          estimatedTt,
          estimatedPtv,
          // Anchor for progress/current-stop tracking: the scheduled time when we have one, otherwise
          // the live estimate — so an untracked tram (TramTracker estimates only, no schedule) still
          // tracks progress.
          utcAnchor: scheduledUtc ?? estimated,
          position: stopPosition(s),
          wheelchairBoarding: s?.wheelchair_boarding ?? null,
        };
      });
    }

    // Gate real-time until the run has actually departed. PTV/GTFS-R return per-stop estimates for a
    // run well before it starts (often just echoing the schedule), so without this the whole timeline
    // reads as live half an hour early. "Departed" = now has reached the first stop's time (minute
    // granularity, matching the HH:MM display). Before that, drop the estimates and fall back to the
    // schedule — but only when we actually have scheduled times (an estimate-only tram has nothing to
    // fall back to, so it keeps its predictions).
    const firstT = rows[0]?.estimated ?? rows[0]?.scheduled ?? null;
    const departed =
      firstT != null &&
      Math.floor(new Date(firstT).getTime() / 60000) <= Math.floor(now / 60000);
    const hasScheduled = rows.some((r) => r.scheduled != null);
    const gated =
      departed || !hasScheduled
        ? rows
        : rows.map((r) => ({
            ...r,
            estimated: null,
            estimatedTt: null,
            estimatedPtv: null,
            utcAnchor: r.scheduled,
          }));

    // Interleave skipped stations (express runs) after the served stop they follow. Only in the GTFS
    // branch, where `gated` aligns 1:1 with `gtfsSorted` so `afterStopSequence` resolves by index.
    if (skips.length === 0 || gtfsSorted.length === 0) return gated;
    const skipsBySeq = new Map(
      skips.map((s) => [s.afterStopSequence, s.stops]),
    );
    const merged: TimelineStop[] = [];
    for (let i = 0; i < gated.length; i++) {
      merged.push(gated[i]);
      const skipped = skipsBySeq.get(gtfsSorted[i].stop_sequence);
      if (skipped)
        for (const s of skipped)
          merged.push({
            key: `skip-${s.stop_id}-${gtfsSorted[i].stop_sequence}`,
            name: s.stop_name,
            scheduled: null,
            estimated: null,
            estimatedTt: null,
            estimatedPtv: null,
            utcAnchor: null,
            position:
              s.stop_lat != null && s.stop_lon != null
                ? { lat: s.stop_lat, lng: s.stop_lon }
                : null,
            wheelchairBoarding: s.wheelchair_boarding,
            skipped: true,
          });
    }
    return merged;
  }, [
    gtfsData,
    ptvSorted,
    stopMap,
    serviceDate,
    tripStopDelays,
    tramTrackerByStop,
    skips,
    now,
  ]);

  // hasTimes drives progress tracking (passed/current stop highlight): true whenever any stop
  // has a UTC anchor — either from PTV or derived from GTFS scheduled times + service date.
  const hasTimes = timelineStops.some((s) => s.utcAnchor !== null);

  return { timelineStops, hasTimes, loading };
}
