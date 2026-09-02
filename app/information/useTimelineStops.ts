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
const EMPTY_TT_STOPS: { stopId: string; estimated: string }[] = [];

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

// Reconcile the GTFS stop pattern against TramTracker's, for a tram whose run we've confirmed IS this trip.
// TramTracker knows what the tram is actually doing; the static pattern can be a stale or wrong variant.
//
// Three properties of the source shape the rules, and each one narrows what we're willing to assert:
//   1. It returns the stops AHEAD of the tram, so it says nothing about the ones behind. The override
//      starts at the first GTFS stop TramTracker also lists and leaves everything before it untouched.
//   2. A GTFS stop sitting BETWEEN two TramTracker-confirmed stops is one the tram demonstrably passes
//      without serving → mark it skipped (the muted "does not stop here" row express runs already use)
//      rather than dropping it, so the difference stays visible.
//   3. GTFS stops after TramTracker's LAST prediction are DROPPED. TramTracker lists every remaining stop
//      of a run, so its last entry is the tram's actual destination, not the edge of a prediction window
//      — sampled across in-service trams, six of seven ended exactly on their GTFS terminus and the
//      seventh was a genuine short working. Dropped rather than skipped (rule 2's treatment) because the
//      two say different things: a skipped stop is one the tram passes without serving, which is worth
//      showing, while these are stops it never reaches at all. A tram short-working to Elizabeth
//      St/Flinders St on a route 70 trip booked through to Docklands ends its timeline there.
// A stop TramTracker lists that GTFS lacks is inserted at TramTracker's position for it.
//
// Deliberately does NOT touch the drawn shape — the polyline still follows GTFS, so a real divergence
// between the two shows up on the map rather than being silently papered over.
export function applyTramTrackerPattern(
  rows: TimelineStop[],
  ttStops: { stopId: string; estimated: string }[],
  stopMap: Map<string, Stop> | null | undefined,
): TimelineStop[] {
  if (ttStops.length === 0 || rows.length === 0) return rows;
  const ttIds = new Set(ttStops.map((t) => t.stopId));

  // Where TramTracker's knowledge starts. No overlap at all means the run isn't this trip after all —
  // leave GTFS alone rather than rewriting the whole pattern off a bad match.
  const anchor = rows.findIndex((r) => ttIds.has(r.stopId ?? ""));
  if (anchor < 0) return rows;

  const skip = (row: TimelineStop): TimelineStop => ({
    ...row,
    skipped: true,
    scheduled: null,
    estimated: null,
    estimatedTt: null,
    estimatedPtv: null,
    utcAnchor: null,
  });

  const out: TimelineStop[] = rows.slice(0, anchor);
  // Rows emitted as skipped, and where, so a later out-of-order TramTracker entry can undo one.
  const skipped = new Map<string, { at: number; row: TimelineStop }>();
  let cursor = anchor; // next unconsumed GTFS row
  for (const { stopId, estimated } of ttStops) {
    let found = -1;
    for (let i = cursor; i < rows.length; i++)
      if (rows[i].stopId === stopId) {
        found = i;
        break;
      }
    if (found >= 0) {
      // Everything the run stepped over on its way here is a stop it doesn't serve.
      for (let i = cursor; i < found; i++) {
        skipped.set(rows[i].stopId ?? "", { at: out.length, row: rows[i] });
        out.push(skip(rows[i]));
      }
      out.push(rows[found]);
      cursor = found + 1;
      continue;
    }
    // Not ahead of the cursor but already emitted, so TramTracker has listed two stops out of order
    // rather than found a new one. That happens: on four pairs network-wide its stop NAMES are transposed
    // against its own coordinates (2071/2072 St Kilda Town Hall and Chapel St, routes 3 and 16) and its
    // sequence follows the names, so it serves them in the opposite order to GTFS. Both readings of that
    // are wrong — inserting shows the stop twice, and the pass above has already marked it skipped, i.e.
    // "does not stop here" for a stop TramTracker is predicting. So undo the skip and keep GTFS's order;
    // TramTracker asserts no order between stops it predicts for the same minute, which is exactly the
    // case these pairs are in. matchTramTrip groups them for the same reason.
    const wrongOrder = skipped.get(stopId);
    if (wrongOrder) {
      out[wrongOrder.at] = wrongOrder.row;
      skipped.delete(stopId);
      continue;
    }
    if (out.some((row) => row.stopId === stopId)) continue; // served already; don't duplicate it
    // TramTracker serves a stop the static pattern doesn't have — insert it here, in its order.
    const stop = stopMap?.get(stopId);
    if (!stop) continue; // not a stop we know at all; nothing to place or draw
    out.push({
      key: `tt-${stopId}`,
      stopId,
      name: stop.stop_name ?? stopId,
      scheduled: null,
      estimated,
      estimatedTt: estimated,
      estimatedPtv: null,
      utcAnchor: estimated,
      position: stopPosition(stop),
      wheelchairBoarding: stop.wheelchair_boarding ?? null,
    });
  }
  // Rule 3: the run ends at TramTracker's last prediction, so the scheduled trip's remaining rows describe
  // a journey this tram doesn't make — drop them and let the timeline end where the tram does.
  return out;
}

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
  tramTrackerStops = EMPTY_TT_STOPS,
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
  // TramTracker's own view of the run, in order — see applyTramTrackerPattern. Only pass it when the run
  // has been confirmed to BE this trip (route + direction agree); an empty list disables the override.
  tramTrackerStops?: { stopId: string; estimated: string }[];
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
        stopId: null,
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
          stopId: st.stop_id ?? null,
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
    // TramTracker's estimates SURVIVE the gate — only PTV's are dropped. The gate is about a source that
    // echoes the timetable back as real-time before anything has moved; TramTracker doesn't do that,
    // because its estimates only exist for a tram it has actually seen on a board.
    //
    // Keeping them matters most exactly where the gate misfires: it asks whether the run has reached its
    // ORIGIN, which a tram matched to a trip it is about to start hasn't — on the City Circle every lap
    // is the same route to the same destination, so a tram finishing one lap gets assigned the next one
    // and reads as not-yet-departed for the last few minutes of the lap it is visibly running. Tram 1010
    // sat on a trip booked from 15:27 at 15:24, and the whole timeline fell back to bare schedule while
    // the sweep held 16 TramTracker times for it (and its stops' own boards showed them).
    const gated =
      departed || !hasScheduled
        ? rows
        : rows.map((r) => ({
            ...r,
            estimated: r.estimatedTt,
            estimatedPtv: null,
            utcAnchor: r.scheduled ?? r.estimatedTt,
          }));

    // Interleave skipped stations (express runs) after the served stop they follow. Only in the GTFS
    // branch, where `gated` aligns 1:1 with `gtfsSorted` so `afterStopSequence` resolves by index.
    if (skips.length === 0 || gtfsSorted.length === 0)
      return applyTramTrackerPattern(gated, tramTrackerStops, stopMap);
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
            stopId: s.stop_id,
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
    return applyTramTrackerPattern(merged, tramTrackerStops, stopMap);
  }, [
    gtfsData,
    ptvSorted,
    stopMap,
    serviceDate,
    tripStopDelays,
    tramTrackerByStop,
    tramTrackerStops,
    skips,
    now,
  ]);

  // hasTimes drives progress tracking (passed/current stop highlight): true whenever any stop
  // has a UTC anchor — either from PTV or derived from GTFS scheduled times + service date.
  const hasTimes = timelineStops.some((s) => s.utcAnchor !== null);

  return { timelineStops, hasTimes, loading };
}
