import React from "react";
import { setTramHistoryAt } from "../lib/live-trams";
import { setClockFrozenAt } from "./useClock";

// Time travel: show the map as it was at a stored instant instead of now.
//
// Debug only, and deliberately so — it is a tool for asking "what did we actually have when that looked
// wrong?", which is the question most of this codebase's bugs have needed answering. The data behind it
// is the tram archive (see scripts/archive-trams.ts), so it can only reach back as far as that has been
// running, and it can only show TRAMS: the archive captures the tram GTFS-R feeds and the TramTracker
// scans, and nothing for trains or buses.
//
// One instant for the whole app, held here rather than passed down, because every surface has to agree
// about which moment it is describing. A marker from 2pm last Tuesday next to a status dot from now is
// worse than either alone.

/** The span the archive can answer for, or null while it is unknown / it holds nothing. */
export type ArchiveCoverage = { from: number; to: number } | null;

export type HistoryValue = {
  /** The instant being shown, epoch ms, or null when the map is live. */
  at: number | null;
  coverage: ArchiveCoverage;
  setAt: (at: number | null) => void;
};

/**
 * Where a picker starts when debug mode is switched on — the map's, and each debug page's.
 *
 * Temporary, and a testing convenience rather than a feature: it is the instant the current round of
 * bugs is being reproduced at, so opening any of them lands straight on it instead of needing the date
 * typed in each reload. Set it to null to have them all start live again.
 */
export const DEBUG_DEFAULT_AT: number | null = Date.parse(
  "2026-09-11T20:01:00+10:00",
);

const LIVE: HistoryValue = { at: null, setAt: () => {}, coverage: null };

export const HistoryContext = React.createContext<HistoryValue>(LIVE);

/** True when the map is showing an archived instant — use this rather than testing `at` by hand. */
export function useIsHistory(): boolean {
  return React.useContext(HistoryContext).at != null;
}

/**
 * Owns the chosen instant. Mounted once, at the top of the map.
 *
 * `enabled` is the debug gate. Turning it off snaps back to live rather than leaving a stale moment on
 * screen with no control to clear it — a map frozen at a past instant with nothing saying so is the one
 * failure mode of this feature that would be hard to diagnose.
 */
/**
 * What the archive can answer for, fetched once. Cheap — two directory reads and one block — and shared
 * by the map's picker and each debug page's, so all of them clamp to the same range.
 */
export function useArchiveCoverage(enabled = true): ArchiveCoverage {
  const [coverage, setCoverage] = React.useState<ArchiveCoverage>(null);
  React.useEffect(() => {
    if (!enabled) return;
    let live = true;
    fetch("/api/history/coverage")
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { from: number | null; to: number | null } | null) => {
        if (!live) return;
        setCoverage(
          body && body.from != null && body.to != null
            ? { from: body.from, to: body.to }
            : null,
        );
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [enabled]);
  return coverage;
}

export function useHistory(enabled: boolean): HistoryValue {
  const [at, setAt] = React.useState<number | null>(
    enabled ? DEBUG_DEFAULT_AT : null,
  );
  const coverage = useArchiveCoverage(enabled);

  // Jump to the default on enable, and back to live on disable — both during render rather than in an
  // effect, so the map never paints a frame showing a past instant with the control that clears it
  // already gone. Same pattern as Maps' `prevSelected`.
  const [wasEnabled, setWasEnabled] = React.useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    setAt(enabled ? DEBUG_DEFAULT_AT : null);
  }

  // Two module-level singletons can't read this context, so they are told instead: the tram store (its
  // own polling) and the app clock (read from outside React by the marker layer). Done in an effect
  // rather than in `setAt`, so the snap-back above goes through the same path.
  React.useEffect(() => {
    setClockFrozenAt(at);
    setTramHistoryAt(at);
  }, [at]);

  return React.useMemo(() => ({ at, setAt, coverage }), [at, coverage]);
}
