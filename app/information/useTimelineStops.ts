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

// Stable empty so render can return it without minting a new array each pass (which would churn deps).
const EMPTY_SKIPS: TripSkip[] = [];

// GTFS platform_code as a badge value — numeric-ish only, so placeholders ("Replacement bus") drop out.
const platformOf = (code: string | undefined | null): string | null => {
  const v = String(code ?? "").trim();
  return /^\d+[A-Za-z]?$/.test(v) ? v : null;
};

// A GTFS stop's PTV Timetable stop_id, parsed from its stop_url (…/stop/{id}/…) — the same id RunStop
// carries. Lets the timeline match run-pattern stops to GTFS stops by IDENTITY, not list index.
const ptvIdOfStop = (s: Stop | undefined): number | null => {
  const m = /\/stop\/(\d+)\//.exec(s?.stop_url ?? "");
  return m ? Number(m[1]) : null;
};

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
  // Stable dep + fetch param for the merged case.
  const variantKey = variantShapeIds?.length ? variantShapeIds.join(",") : "";
  // One key identifying the current fetch input (merged variant OR single trip). The fetched data is
  // stored against it, so render derives `loading`/empty below — no synchronous reset setState in the
  // effect (which would cascade renders), and one input's data never leaks into another's view.
  const inputKey = variantKey
    ? `v:${variantKey}`
    : gtfsTripId
      ? `t:${gtfsTripId}`
      : "";
  const [fetched, setFetched] = React.useState<{
    key: string;
    gtfsData: StopTime[] | null;
    skips: TripSkip[];
  }>({ key: "", gtfsData: null, skips: EMPTY_SKIPS });
  React.useEffect(() => {
    if (!inputKey) return;
    let cancelled = false;
    // Merged variant: fetch the union of the group's served stops (no skips — they're all served).
    if (variantKey) {
      getVariantStops(variantKey.split(","))
        .then((d) => {
          if (!cancelled)
            setFetched({ key: inputKey, gtfsData: d, skips: EMPTY_SKIPS });
        })
        .catch(() => {
          if (!cancelled)
            setFetched({ key: inputKey, gtfsData: null, skips: EMPTY_SKIPS });
        });
      return () => {
        cancelled = true;
      };
    }
    // Single trip: its scheduled stops + the stations it skips (express runs), fetched together so both
    // land in one commit. (inputKey non-empty + not variant ⇒ gtfsTripId is set; guard narrows for TS.)
    if (!gtfsTripId)
      return () => {
        cancelled = true;
      };
    Promise.allSettled([
      getStopTimesForTrip(gtfsTripId),
      getSkipsForTrip(gtfsTripId),
    ]).then(([dRes, sRes]) => {
      if (cancelled) return;
      setFetched({
        key: inputKey,
        gtfsData: dRes.status === "fulfilled" ? dRes.value : null,
        skips: sRes.status === "fulfilled" ? sRes.value : EMPTY_SKIPS,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [inputKey, variantKey, gtfsTripId]);

  // Derived (no reset setState): empty until this input's fetch lands; `loading` = have input, no data yet.
  const loading = inputKey !== "" && fetched.key !== inputKey;
  const gtfsData = fetched.key === inputKey ? fetched.gtfsData : null;
  const skips = fetched.key === inputKey ? fetched.skips : EMPTY_SKIPS;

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

      // Match run-pattern stops to GTFS stops by PTV stop id, not by list index: a City Loop metro run
      // includes loop stops the direct GTFS trip lacks (19 vs 16 here), so index-zipping mis-assigned
      // platforms AND estimates (Flemington Bridge inheriting Southern Cross's platform 11).
      const ptvById = new Map<number, (typeof ptvSorted)[number]>();
      for (const ps of ptvSorted) ptvById.set(ps.stopId, ps);

      rows = gtfsSorted.map((st): TimelineStop => {
        const s = stopMap?.get(st.stop_id ?? "");
        const pid = ptvIdOfStop(s);
        const ptv = pid != null ? ptvById.get(pid) : undefined;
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
          // GTFS scheduled platform; effective = the live run-pattern platform when present, else the
          // GTFS scheduled. A difference flags a platform change on the row.
          scheduledPlatform: platformOf(s?.platform_code),
          platform: platformOf(ptv?.platform) ?? platformOf(s?.platform_code),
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
