import type { StopTime } from "@/types/stop-time";
import { RunPattern } from "@/types/runpattern";
import { Stop, StopDetail } from "@/types/stop";
import React from "react";
import {
  getStopTimes,
  getVariantStops,
} from "../util";
import { gtfsLocalToUtcIso } from "../lib/gtfs";
import { stopDisplayName } from "../lib/stop-name";
import { stopPosition } from "./format";
import { TimelineStop } from "./types";
import { useNow } from "../hooks/useClock";
import { getStops } from "../util";

/** Stop records fetched for a timeline, kept for the session. Shared across selections — the same stops
 *  recur constantly (every run on a line, both directions) and they do not change between ingests. */
const STOP_DETAIL_CACHE = new Map<string, StopDetail>();

// Stable empty so render can return it without minting a new array each pass (which would churn deps).
const EMPTY_TT_STOPS: { estimated: string; stopId: string }[] = [];

// GTFS platform_code as a badge value — numeric-ish only, so placeholders ("Replacement bus") drop out.
const platformOf = (code: string | undefined | null): string | null => {
  const v = String(code ?? "").trim();
  return /^\d+[A-Za-z]?$/.test(v) ? v : null;
};

// A GTFS stop's PTV Timetable stop_id — the same id RunStop carries. Lets the timeline match
// run-pattern stops to GTFS stops by IDENTITY, not list index. Derived at ingest (see
// scripts/build-stop-fields.ts); this used to re-parse it out of the stop's PTV url per stop per render.
const ptvIdOfStop = (stop: Stop | undefined): number | null =>
  stop?.ptvId ?? null;

// Reduce the GTFS stop pattern to the stops TramTracker names for THIS tram, for a run we've confirmed
// IS this trip. TramTracker knows what the tram is actually doing; the static pattern can be a stale or
// wrong variant, and it lists every stop on the line rather than the ones this run serves.
//
// The rule is flat: a stop TramTracker has not named for this tram is not shown. That covers
//   · stops BETWEEN two named ones, previously kept as muted "does not stop here" rows. TramTracker
//     naming its neighbours and not it is enough to leave it out;
//   · stops PAST the last one named, which the run never reaches — a tram short-working to Elizabeth
//     St/Flinders St on a route 70 trip booked through to Docklands ends its timeline there.
//
// The HEAD is the exception, and `knownFromStart` decides it. When the sweep watched the run begin, its
// stop list is the whole run and the pattern's earlier rows are a leg this tram never made, so they go
// the same way as the tail. When the sweep picked the tram up mid-journey, TramTracker's silence about
// those stops is OUR gap and not a statement about the tram, so the scheduled pattern still accounts for
// where it came from — which also keeps the stop list the same length as the line the map draws from the
// matched shape. Tram 6067 was the case for it: seven named stops from Collins St against a thirty-stop
// pattern from Toorak, so the map drew the whole run and the timeline started in the city.
//
// "Named" means named by either TramTracker source: the per-tram NextPredictedStopsDetails array, which
// is the whole of the run ahead, or a stop board that reported the tram, which is the only record of the
// stops behind it once the array has moved on. Both are the same claim — TramTracker says this tram calls
// here — and the sweep accumulates them into one list per run (see TramSighting.estimates).
//
// W8 trams are exempt, and the caller enforces that by passing no stops at all: TramTracker publishes no
// array for them (the City Circle's per-tram endpoint returns nothing), so for a W8 the only thing this
// rule could do is cut the run down to the handful of stops whose boards happened to catch it.
//
// Stops are emitted in the PATTERN's order, not TramTracker's. On four pairs network-wide its stop names
// are transposed against its own coordinates (2071/2072 St Kilda Town Hall and Chapel St, routes 3 and
// 16) and its sequence follows the names, so it reports them in the opposite order to GTFS; it also
// asserts no order at all between stops it predicts for the same minute, which is exactly the case those
// pairs are in. A stop TramTracker names that the pattern lacks has no position in that order, so it goes
// in at TramTracker's own place for it.
//
// Deliberately does NOT touch the drawn shape — the polyline still follows GTFS, so a real divergence
// between the two shows up on the map rather than being silently papered over.
export function applyTramTrackerPattern(
  rows: TimelineStop[],
  ttStops: { estimated: string; stopId: string }[],
  // A resolver rather than the stop map: a timeline's stops are fetched per selection now (see
  // stopFor), so the map alone would miss any whose mode is switched off.
  stopFor: (id: string | undefined | null) => StopDetail | undefined,
  // True when the sweep watched this run BEGIN, so `ttStops` covers it from its first stop rather than
  // from wherever we happened to find the tram — see TramSighting.runStartKnown.
  knownFromStart = false,
): TimelineStop[] {
  if (ttStops.length === 0 || rows.length === 0) return rows;
  const ttIds = new Set(ttStops.map((stop) => stop.stopId));

  // The pattern, reduced to what TramTracker names — and the order everything is emitted in.
  const named = rows.filter((row) => ttIds.has(row.stopId ?? ""));
  // No overlap at all means the run isn't this trip after all: leave GTFS alone rather than rewriting the
  // whole pattern off a bad match.
  if (named.length === 0) return rows;

  // Everything the pattern puts before the first named stop: the leg we didn't watch, kept unless the
  // sweep saw the run start.
  const anchor = rows.findIndex((row) => ttIds.has(row.stopId ?? ""));
  const out: TimelineStop[] = knownFromStart ? [] : rows.slice(0, anchor);
  const emitted = new Set<string>();
  let cursor = 0; // next unemitted row of `named`
  for (const { stopId, estimated } of ttStops) {
    if (emitted.has(stopId)) continue; // already placed, in the pattern's order
    const at = named.findIndex(
      (row, index) => index >= cursor && row.stopId === stopId,
    );
    if (at >= 0) {
      // Anything the pattern puts BEFORE this stop that TramTracker also names comes first, which is what
      // keeps a transposed pair in GTFS's order rather than TramTracker's.
      for (let index = cursor; index <= at; index++) {
        out.push(named[index]);
        emitted.add(named[index].stopId ?? "");
      }
      cursor = at + 1;
      continue;
    }
    // A stop TramTracker serves that the pattern doesn't have — insert it at TramTracker's position.
    const stop = stopFor(stopId);
    if (!stop) continue; // not a stop we know at all; nothing to place or draw
    out.push({
      key: `tt-${stopId}`,
      stopId,
      name: stopDisplayName(stop) || stopId,
      scheduled: null,
      estimated,
      estimatedTt: estimated,
      estimatedPtv: null,
      utcAnchor: estimated,
      position: stopPosition(stop),
      wheelchairBoarding: stop.wheelchairBoarding ?? null,
    });
    emitted.add(stopId);
  }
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
  tramTrackerDriving = false,
  tramTrackerStops = EMPTY_TT_STOPS,
  tramTrackerFromStart = false,
  patternShapeId,
  stopMap,
  serviceDate,
}: {
  // Names every row the way the map labels the stop — the feed's name in debug mode, TramTracker's
  // otherwise. See stopDisplayName.
  gtfsTripId: string | undefined;
  pattern: RunPattern | null;
  // The pattern to lay out, when it isn't the trip's own: the shape matched from the tram's TramTracker
  // stops (see matchTramTrip). The two disagree for a catalogue-tier match — the shape is the pattern the
  // tram is DRIVING, while the trip is borrowed from today's timetable for its times — and the map draws
  // the shape, so a timeline built on the trip listed stops the line beside it didn't show. Stops come
  // from this shape; scheduled times are still the trip's, joined by stop_id.
  patternShapeId?: string | null;
  // Only live vehicles supply a service date; without one, GTFS times aren't anchored to a
  // day, so static route/variant selections get no past/current/next highlighting.
  serviceDate: string | null;
  stopMap: Map<string, Stop> | null | undefined;
  tramTrackerByStop: Map<string, string>;
  /** TRAMTRACKER IS SPEAKING FOR THIS VEHICLE, so GTFS-R must not speak for it — though it may still be
   *  SHOWN. The row keeps its `estimatedPtv` and StopTimes renders it where TramTracker has nothing, in
   *  the lighter weight that separates the two sources; what this stops is GTFS-R driving the run —
   *  `estimated`, and through it the anchor, the current-stop highlight and the departed test.
   *
   *  Not "TramTracker has a time for this stop" — that is tramTrackerByStop, asked per row. This is
   *  about the SOURCE: the tram is one the sweep is tracking, so TramTracker's silence at a stop is an
   *  answer rather than a gap, and filling it from the schedule overwrites that answer with a guess.
   *
   *  Trackworks are where it stops being academic. With a section closed, TramTracker predicts nothing
   *  through it because nothing runs there, while GTFS-R keeps publishing the timetable plus a delay —
   *  measured live: route 58 at 139 Glenferrie Rd and route 6 at 53 Malvern Rd, TramTracker silent,
   *  GTFS-R predicting 13 and 15 trips respectively. Blending the two prints times for trams that are
   *  not coming, in TramTracker's own column, which is worse than printing nothing. */
  tramTrackerDriving?: boolean;
  // Whether that list covers the run from its first stop, which is what lets the timeline drop the
  // scheduled pattern's earlier rows as well as its later ones. See applyTramTrackerPattern.
  tramTrackerFromStart?: boolean;
  // TramTracker's own view of the run, in order — see applyTramTrackerPattern. Only pass it when the run
  // has been confirmed to BE this trip (route + direction agree); an empty list disables the override.
  tramTrackerStops?: { estimated: string; stopId: string }[];
  tripStopDelays: { delay: number | null; stopSequence: number }[];
  // When a MERGED variant is selected, the union of its group's stops (all patterns) drives the
  // timeline instead of one trip — so every stop shows as served, not an express member's skips greyed.
  variantShapeIds?: string[];
}): { hasTimes: boolean; loading: boolean; timelineStops: TimelineStop[] } {
  // Stable dep + fetch param for the merged case.
  const variantKey = variantShapeIds?.length ? variantShapeIds.join(",") : "";
  // One key identifying the current fetch input (merged variant OR single trip). The fetched data is
  // stored against it, so render derives `loading`/empty below — no synchronous reset setState in the
  // effect (which would cascade renders), and one input's data never leaks into another's view.
  const inputKey = variantKey
    ? `v:${variantKey}`
    : gtfsTripId
      ? `t:${gtfsTripId}${patternShapeId ? `|p:${patternShapeId}` : ""}`
      : "";
  const [fetched, setFetched] = React.useState<{
    gtfsData: StopTime[] | null;
    key: string;
    patternData: StopTime[] | null;
  }>({ key: "", gtfsData: null, patternData: null });
  React.useEffect(() => {
    if (!inputKey) return;
    let cancelled = false;
    // Merged variant: fetch the union of the group's served stops (no skips — they're all served).
    if (variantKey) {
      getVariantStops(variantKey.split(","))
        .then((d) => {
          if (!cancelled)
            setFetched({ key: inputKey, gtfsData: d, patternData: null });
        })
        .catch(() => {
          if (!cancelled)
            setFetched({ key: inputKey, gtfsData: null, patternData: null });
        });
      return () => {
        cancelled = true;
      };
    }
    // Single trip. (inputKey non-empty + not variant ⇒ gtfsTripId is set; guard narrows for TS.)
    if (!gtfsTripId)
      return () => {
        cancelled = true;
      };
    // The skips ride on the calls (see StopTime.skipped), so this is two requests, not three.
    Promise.allSettled([
      getStopTimes(gtfsTripId),
      // One shape id through the merged-variant endpoint = that pattern's own stops, in order.
      patternShapeId
        ? getVariantStops([patternShapeId])
        : Promise.resolve(null),
    ]).then(([dRes, pRes]) => {
      if (cancelled) return;
      setFetched({
        key: inputKey,
        gtfsData: dRes.status === "fulfilled" ? dRes.value : null,
        patternData: pRes.status === "fulfilled" ? pRes.value : null,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [inputKey, variantKey, gtfsTripId, patternShapeId]);

  // Derived (no reset setState): empty until this input's fetch lands; `loading` = have input, no data yet.
  const loading = inputKey !== "" && fetched.key !== inputKey;
  const gtfsData = fetched.key === inputKey ? fetched.gtfsData : null;
  const patternData = fetched.key === inputKey ? fetched.patternData : null;
  // Skipped stations come off the calls themselves (StopTime.skipped), keyed by the call they follow.
  const skipsBySeq = React.useMemo(() => {
    const bySeq = new Map<number, string[]>();
    for (const call of gtfsData ?? [])
      if (call.skipped?.length) bySeq.set(call.sequence, call.skipped);
    return bySeq;
  }, [gtfsData]);

  // EVERY stop this timeline names, as a complete record — fetched rather than read out of the stop map.
  //
  // Two reasons it cannot come from the map. The map holds only the modes the user has switched on, and
  // a route, variant or vehicle stays selectable with its mode off (search and the route list are not
  // filtered by visibility) — so a bus trip viewed with buses hidden listed raw GTFS stop ids where its
  // stop names should be. And accessibility now lives on the detail record, because it is read for the
  // stops of ONE trip at a time and multiplying it across 28,884 stops cost more than fetching it.
  //
  // Cached by id across selections, so opening a second run on the same line fetches only what is new.
  const stopIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const st of gtfsData ?? []) {
      if (st.stopId) ids.add(st.stopId);
      // The stations an express runs past are rows too, and they are not among its own calls — so they
      // have to be asked for here or they would render as bare ids.
      for (const skipped of st.skipped ?? []) ids.add(skipped);
    }
    for (const st of patternData ?? []) if (st.stopId) ids.add(st.stopId);
    return [...ids].sort();
  }, [gtfsData, patternData]);
  const [details, setDetails] =
    React.useState<Map<string, StopDetail>>(STOP_DETAIL_CACHE);
  React.useEffect(() => {
    const missing = stopIds.filter((id) => !STOP_DETAIL_CACHE.has(id));
    if (missing.length === 0) return;
    let cancelled = false;
    void getStops(missing).then((stops) => {
      if (cancelled || stops.length === 0) return;
      for (const stop of stops) STOP_DETAIL_CACHE.set(stop.id, stop);
      // A new Map so React sees the change; the cache itself is shared and keeps growing.
      setDetails(new Map(STOP_DETAIL_CACHE));
    });
    return () => {
      cancelled = true;
    };
  }, [stopIds]);
  // The detail record where it has arrived, the list record meanwhile — so a stop of a VISIBLE mode is
  // named immediately and only its accessibility fills in late.
  const stopFor = React.useCallback(
    (id: string | undefined | null): StopDetail | undefined =>
      id ? (details.get(id) ?? stopMap?.get(id)) : undefined,
    [details, stopMap],
  );

  // The app clock, ticked, so the estimate gate below re-evaluates as time passes.
  const now = useNow(15_000);

  // PTV stops sorted by departure sequence, used for the estimated-time overlay.
  const ptvSorted = React.useMemo(
    () => [...(pattern?.stops ?? [])].sort((a, b) => a.sequence - b.sequence),
    [pattern],
  );

  const timelineStops: TimelineStop[] = React.useMemo(() => {
    const tripSorted: StopTime[] = [...(gtfsData ?? [])].sort(
      (a, b) => a.sequence - b.sequence,
    );
    // Lay the run out along the MATCHED SHAPE's pattern when one was passed, keeping the trip only as a
    // source of times. A stop the two patterns share keeps its scheduled time; one only the shape has
    // gets none, which is the truth — no trip we can name is scheduled to call there. Ambiguous stops
    // (served twice by the trip, as on an out-and-back working) are left untimed rather than joined to
    // the wrong occurrence.
    const gtfsSorted: StopTime[] = patternData?.length
      ? (() => {
          const occurrences = new Map<string, number>();
          const firstCall = new Map<string, StopTime>();
          for (const st of tripSorted) {
            const id = st.stopId ?? "";
            occurrences.set(id, (occurrences.get(id) ?? 0) + 1);
            if (!firstCall.has(id)) firstCall.set(id, st);
          }
          return [...patternData]
            .sort((a, b) => a.sequence - b.sequence)
            .map((st, index) => {
              const id = st.stopId ?? "";
              const timed =
                occurrences.get(id) === 1 ? firstCall.get(id) : undefined;
              return {
                ...st,
                sequence: index + 1,
                arrival: timed?.arrival,
                departure: timed?.departure,
              };
            });
        })()
      : tripSorted;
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
        const s = stopFor(st.stopId);
        const pid = ptvIdOfStop(s);
        const ptv = pid != null ? ptvById.get(pid) : undefined;
        const gtfsTime = st.departure ?? st.arrival ?? null;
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
        const delay = delayForSeq(st.sequence);
        const estimatedTt = tramTrackerByStop.get(st.stopId ?? "") ?? null;
        const estimatedPtv =
          ptv?.estimated ??
          (scheduledUtc && delay != null
            ? new Date(
                new Date(scheduledUtc).getTime() + delay * 1000,
              ).toISOString()
            : null);
        // Primary (progress tracking): TramTracker preferred, else PTV — EXCEPT where TramTracker is the
        // source for this vehicle, when it is TramTracker or nothing. See tramTrackerDriving: a stop
        // TramTracker says nothing about is not a stop for the schedule to answer for, and this value
        // drives the run's own reading of itself (utcAnchor, which stop is current, whether it has
        // departed). `estimatedPtv` still travels on the row, and StopTimes still shows it where
        // TramTracker has nothing — displayed in its own weight, so what a rider sees is "the schedule
        // says about now", not "TramTracker says". It just cannot drive the run.
        const estimated = tramTrackerDriving
          ? estimatedTt
          : (estimatedTt ?? estimatedPtv);
        return {
          key: `${st.stopId}-${st.sequence}`,
          stopId: st.stopId ?? null,
          name: stopDisplayName(s) || st.stopId || "",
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
          scheduledPlatform: platformOf(s?.platformCode),
          platform: platformOf(ptv?.platform) ?? platformOf(s?.platformCode),
          wheelchairBoarding: s?.wheelchairBoarding ?? null,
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
    // The skip list is keyed to the TRIP's stop_sequences, so it can only be interleaved into the trip's
    // own rows — a shape-pattern layout has been renumbered. Express runs are a rail thing and a tram
    // never has skips, which is the only case that supplies a pattern.
    if (skipsBySeq.size === 0 || gtfsSorted.length === 0 || patternData?.length)
      return applyTramTrackerPattern(
        gated,
        tramTrackerStops,
        stopFor,
        tramTrackerFromStart,
      );
    const merged: TimelineStop[] = [];
    for (let i = 0; i < gated.length; i++) {
      merged.push(gated[i]);
      const skipped = skipsBySeq.get(gtfsSorted[i].sequence);
      if (skipped)
        for (const stopId of skipped) {
          // Resolved through the SAME by-id lookup the served stops use, so a skipped station is named,
          // placed and badged for accessibility exactly as a served one is — and its record arrives in
          // the batch this timeline was already making.
          const stop = stopFor(stopId);
          merged.push({
            key: `skip-${stopId}-${gtfsSorted[i].sequence}`,
            stopId,
            name: stop ? stopDisplayName(stop) : stopId,
            scheduled: null,
            estimated: null,
            estimatedTt: null,
            estimatedPtv: null,
            utcAnchor: null,
            position:
              stop?.lat != null && stop.lon != null
                ? { lat: stop.lat, lng: stop.lon }
                : null,
            wheelchairBoarding: stop?.wheelchairBoarding ?? null,
            skipped: true,
          });
        }
    }
    return applyTramTrackerPattern(
      merged,
      tramTrackerStops,
      stopFor,
      tramTrackerFromStart,
    );
  }, [
    stopFor,
    gtfsData,
    patternData,
    ptvSorted,
    serviceDate,
    tripStopDelays,
    tramTrackerByStop,
    tramTrackerDriving,
    tramTrackerStops,
    tramTrackerFromStart,
    skipsBySeq,
    now,
  ]);

  // hasTimes drives progress tracking (passed/current stop highlight): true whenever any stop
  // has a UTC anchor — either from PTV or derived from GTFS scheduled times + service date.
  const hasTimes = timelineStops.some((s) => s.utcAnchor !== null);

  return { timelineStops, hasTimes, loading };
}
