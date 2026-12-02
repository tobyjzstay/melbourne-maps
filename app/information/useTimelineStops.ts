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

/** Stop records fetched for timelines, kept for the session: the same stops recur constantly and don't
 *  change between ingests. */
const STOP_DETAIL_CACHE = new Map<string, StopDetail>();

// Stable empty, so it doesn't churn deps.
const EMPTY_TT_STOPS: { estimated: string; stopId: string }[] = [];

// Numeric-ish platform_code only, so placeholders ("Replacement bus") drop out.
const platformOf = (code: string | undefined | null): string | null => {
  const v = String(code ?? "").trim();
  return /^\d+[A-Za-z]?$/.test(v) ? v : null;
};

// A GTFS stop's PTV Timetable stop_id (as on RunStop), so run-pattern stops match GTFS stops by identity,
// not list index. Derived at ingest (scripts/build-stop-fields.ts).
const ptvIdOfStop = (stop: Stop | undefined): number | null =>
  stop?.ptvId ?? null;

// Reduce the GTFS pattern to the stops TramTracker names for this tram, for a run confirmed to be this
// trip: the static pattern can be a stale or wrong variant, and lists every stop on the line.
//
// A stop TramTracker hasn't named is dropped, both between named stops and past the last (a route 70 trip
// booked to Docklands short-working to Elizabeth St/Flinders St ends there). The head is the exception:
// unless `knownFromStart`, TramTracker's silence before the first named stop is our gap, so those rows stay
// and the list matches the line the map draws (tram 6067: seven named stops from Collins St against a
// thirty-stop pattern from Toorak). "Named" is either source: the per-tram NextPredictedStopsDetails array
// or a board that reported the tram, accumulated per run (TramSighting.estimates).
//
// W8 trams are exempt via the caller passing no stops: they have no per-tram array, so this would cut the
// run to the few stops whose boards caught it.
//
// Emitted in the pattern's order, not TramTracker's: on four pairs its names are transposed against its
// coordinates (2071/2072, routes 3 and 16) and its sequence follows the names; it asserts no order between
// same-minute stops. A named stop the pattern lacks goes in at TramTracker's place for it.
//
// The drawn shape stays GTFS, so a real divergence shows on the map.
export function applyTramTrackerPattern(
  rows: TimelineStop[],
  ttStops: { estimated: string; stopId: string }[],
  // A resolver, not the stop map: the map would miss stops whose mode is switched off (see stopFor).
  stopFor: (id: string | undefined | null) => StopDetail | undefined,
  // The sweep watched this run begin, so `ttStops` covers it from its first stop. See
  // TramSighting.runStartKnown.
  knownFromStart = false,
): TimelineStop[] {
  if (ttStops.length === 0 || rows.length === 0) return rows;
  const ttIds = new Set(ttStops.map((stop) => stop.stopId));

  // Also the order everything is emitted in.
  const named = rows.filter((row) => ttIds.has(row.stopId ?? ""));
  // No overlap: the run isn't this trip after all, so leave GTFS alone.
  if (named.length === 0) return rows;

  // The pattern's rows before the first named stop: the leg we didn't watch.
  const anchor = rows.findIndex((row) => ttIds.has(row.stopId ?? ""));
  const out: TimelineStop[] = knownFromStart ? [] : rows.slice(0, anchor);
  const emitted = new Set<string>();
  let cursor = 0; // next unemitted row of `named`
  for (const { stopId, estimated } of ttStops) {
    if (emitted.has(stopId)) continue;
    const at = named.findIndex(
      (row, index) => index >= cursor && row.stopId === stopId,
    );
    if (at >= 0) {
      // Pattern rows before this stop that TramTracker also names come first, keeping a transposed pair in
      // GTFS's order.
      for (let index = cursor; index <= at; index++) {
        out.push(named[index]);
        emitted.add(named[index].stopId ?? "");
      }
      cursor = at + 1;
      continue;
    }
    // A stop TramTracker serves that the pattern lacks, inserted at TramTracker's position.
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

// The merged stop timeline for the selected trip/route: GTFS stops (positions, local scheduled times)
// overlaid with PTV run-pattern, GTFS-R delay and TramTracker estimates. PTV-only stops until GTFS loads.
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
  gtfsTripId: string | undefined;
  pattern: RunPattern | null;
  // The pattern to lay out when it isn't the trip's own: the shape matched from the tram's TramTracker
  // stops (matchTramTrip). For a catalogue-tier match the trip is borrowed only for its times, and the map
  // draws the shape, so stops come from here; scheduled times are still the trip's, joined by stop_id.
  patternShapeId?: string | null;
  // Only live vehicles supply one; without it GTFS times aren't anchored to a day, so no progress
  // highlight.
  serviceDate: string | null;
  stopMap: Map<string, Stop> | null | undefined;
  tramTrackerByStop: Map<string, string>;
  /** The sweep is tracking this tram, so its silence at a stop is an answer, and GTFS-R must not drive the
   *  run (`estimated`, the anchor, current stop, departed test). `estimatedPtv` is still shown where
   *  TramTracker has nothing, in the lighter weight.
   *
   *  Trackworks: TramTracker predicts nothing through a closed section while GTFS-R keeps publishing the
   *  timetable plus a delay (route 58 at 139 Glenferrie Rd: GTFS-R predicting 13 trips, TramTracker
   *  silent). */
  tramTrackerDriving?: boolean;
  // Lets the timeline drop the pattern's earlier rows as well as its later ones. See
  // applyTramTrackerPattern.
  tramTrackerFromStart?: boolean;
  // Pass only when the run is confirmed to be this trip (route + direction agree); empty disables the
  // override.
  tramTrackerStops?: { estimated: string; stopId: string }[];
  tripStopDelays: { delay: number | null; stopSequence: number }[];
  // A merged variant: the union of its group's stops drives the timeline, so every stop shows as served
  // rather than an express member's skips greyed.
  variantShapeIds?: string[];
}): { hasTimes: boolean; loading: boolean; timelineStops: TimelineStop[] } {
  const variantKey = variantShapeIds?.length ? variantShapeIds.join(",") : "";
  // Fetched data is stored against this key and `loading` derived in render, so no synchronous reset
  // setState and no data leaking between inputs.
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
    // The union of the group's served stops; no skips, since all are served.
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
    // inputKey set and not a variant ⇒ gtfsTripId is set; the guard narrows for TS.
    if (!gtfsTripId)
      return () => {
        cancelled = true;
      };
    // The skips ride on the calls (StopTime.skipped), so two requests, not three.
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

  const loading = inputKey !== "" && fetched.key !== inputKey;
  const gtfsData = fetched.key === inputKey ? fetched.gtfsData : null;
  const patternData = fetched.key === inputKey ? fetched.patternData : null;
  // Keyed by the call each skipped station follows.
  const skipsBySeq = React.useMemo(() => {
    const bySeq = new Map<number, string[]>();
    for (const call of gtfsData ?? [])
      if (call.skipped?.length) bySeq.set(call.sequence, call.skipped);
    return bySeq;
  }, [gtfsData]);

  // Every stop this timeline names, fetched rather than read from the stop map: the map holds only modes
  // switched on, while a route stays selectable with its mode off (a bus trip with buses hidden listed raw
  // ids). Accessibility also lives only on the detail record. Cached across selections.
  const stopIds = React.useMemo(() => {
    const ids = new Set<string>();
    for (const st of gtfsData ?? []) {
      if (st.stopId) ids.add(st.stopId);
      // An express's skipped stations are rows too, but not among its calls.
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
      // A new Map so React sees the change; the cache itself is shared.
      setDetails(new Map(STOP_DETAIL_CACHE));
    });
    return () => {
      cancelled = true;
    };
  }, [stopIds]);
  // The list record until the detail arrives, so a stop of a visible mode is named immediately.
  const stopFor = React.useCallback(
    (id: string | undefined | null): StopDetail | undefined =>
      id ? (details.get(id) ?? stopMap?.get(id)) : undefined,
    [details, stopMap],
  );

  // Ticked, so the estimate gate below re-evaluates as time passes.
  const now = useNow(15_000);

  const ptvSorted = React.useMemo(
    () => [...(pattern?.stops ?? [])].sort((a, b) => a.sequence - b.sequence),
    [pattern],
  );

  const timelineStops: TimelineStop[] = React.useMemo(() => {
    const tripSorted: StopTime[] = [...(gtfsData ?? [])].sort(
      (a, b) => a.sequence - b.sequence,
    );
    // Lay out along the matched shape's pattern when given, the trip only supplying times. A stop only the
    // shape has gets no time (none is scheduled there); a stop the trip serves twice (out-and-back) stays
    // untimed rather than joining the wrong occurrence.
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
      // GTFS not loaded yet: show PTV-only stops so something appears immediately.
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
      // A stop's delay is the last TripUpdate at or before its sequence (GTFS-RT propagates delays
      // forward).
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

      // By PTV stop id, not index: a City Loop metro run has loop stops the direct GTFS trip lacks (19 vs
      // 16), and index-zipping gave Flemington Bridge Southern Cross's platform 11.
      const ptvById = new Map<number, (typeof ptvSorted)[number]>();
      for (const ps of ptvSorted) ptvById.set(ps.stopId, ps);

      rows = gtfsSorted.map((st): TimelineStop => {
        const s = stopFor(st.stopId);
        const pid = ptvIdOfStop(s);
        const ptv = pid != null ? ptvById.get(pid) : undefined;
        const gtfsTime = st.departure ?? st.arrival ?? null;
        // As a UTC ISO, matching `estimated`. Only for live runs: without a service date it would mislead.
        const scheduledUtc =
          ptv?.scheduled ??
          (serviceDate && gtfsTime
            ? gtfsLocalToUtcIso(serviceDate, gtfsTime)
            : null);
        // Two live sources, side by side: TramTracker (keyed by stop_id) and PTV (run pattern, else GTFS-R
        // delay).
        const delay = delayForSeq(st.sequence);
        const estimatedTt = tramTrackerByStop.get(st.stopId ?? "") ?? null;
        const estimatedPtv =
          ptv?.estimated ??
          (scheduledUtc && delay != null
            ? new Date(
                new Date(scheduledUtc).getTime() + delay * 1000,
              ).toISOString()
            : null);
        // TramTracker preferred, else PTV, except when TramTracker is driving: then TramTracker or nothing.
        // See tramTrackerDriving. `estimatedPtv` is still shown, it just cannot drive the run.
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
          // Scheduled when available, else the estimate, so an untracked tram (estimates only) still tracks
          // progress.
          utcAnchor: scheduledUtc ?? estimated,
          position: stopPosition(s),
          // A difference from the live `platform` flags a platform change on the row.
          scheduledPlatform: platformOf(s?.platformCode),
          platform: platformOf(ptv?.platform) ?? platformOf(s?.platformCode),
          wheelchairBoarding: s?.wheelchairBoarding ?? null,
        };
      });
    }

    // Real-time only once the run has departed (now reaches the first stop's minute): PTV/GTFS-R publish
    // estimates well before a run starts, often echoing the schedule, so it read live half an hour early.
    // An estimate-only tram has no schedule to fall back to and keeps its predictions.
    const firstT = rows[0]?.estimated ?? rows[0]?.scheduled ?? null;
    const departed =
      firstT != null &&
      Math.floor(new Date(firstT).getTime() / 60000) <= Math.floor(now / 60000);
    const hasScheduled = rows.some((r) => r.scheduled != null);
    // TramTracker's estimates survive the gate: they only exist for a tram seen on a board. And the gate
    // misfires where it matters: on the City Circle a tram finishing one lap is matched to the next and
    // reads as not departed (tram 1010 at 15:24 on a 15:27 trip fell back to bare schedule with 16
    // TramTracker times held).
    const gated =
      departed || !hasScheduled
        ? rows
        : rows.map((r) => ({
            ...r,
            estimated: r.estimatedTt,
            estimatedPtv: null,
            utcAnchor: r.scheduled ?? r.estimatedTt,
          }));

    // Interleave skipped stations after the served stop they follow. Only in the GTFS branch, where `gated`
    // aligns 1:1 with `gtfsSorted`; a shape-pattern layout is renumbered, but only trams supply one and
    // trams never skip.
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
          // The same lookup as served stops, so a skipped station is named, placed and badged alike, from
          // the batch already being fetched.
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

  // True when any stop has a UTC anchor (from PTV, or GTFS scheduled + service date).
  const hasTimes = timelineStops.some((s) => s.utcAnchor !== null);

  return { timelineStops, hasTimes, loading };
}
