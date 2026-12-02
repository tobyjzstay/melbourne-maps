import React from "react";
import { setTramHistoryAt } from "../lib/live-trams";
import { setClockFrozenAt } from "./useClock";

// Time travel: show the map as it was at a stored instant instead of now. Debug only. Backed by the
// tram archive (scripts/archive-trams.ts), so it shows trams only, and only as far back as that has
// run.
//
// One instant for the whole app, held here, because every surface has to agree which moment it
// describes: a marker from last Tuesday beside a status dot from now is worse than either alone.

/** The span the archive can answer for, or null while unknown or empty. */
export type ArchiveCoverage = { from: number; to: number } | null;

export type HistoryValue = {
  /** Epoch ms, or null when the map is live. */
  at: number | null;
  coverage: ArchiveCoverage;
  setAt: (at: number | null) => void;
};

const LIVE: HistoryValue = { at: null, setAt: () => {}, coverage: null };

export const HistoryContext = React.createContext<HistoryValue>(LIVE);

export function useIsHistory(): boolean {
  return React.useContext(HistoryContext).at != null;
}

/** Fetched once (two directory reads and one block) and shared by the map's picker and each debug
 *  page's, so all of them clamp to the same range. */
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

/** Owns the chosen instant; mounted once, at the top of the map. Disabling it snaps back to live: a map
 *  frozen at a past instant with nothing saying so would be hard to diagnose. */
export function useHistory(enabled: boolean): HistoryValue {
  // Starts live: opening on a fixed instant meant switching debug on silently moved the map into the
  // past.
  const [at, setAt] = React.useState<number | null>(null);
  const coverage = useArchiveCoverage(enabled);

  // Back to live on disable, during render rather than in an effect, so the map never paints a past
  // instant with the control that clears it already gone. Same pattern as Maps' `prevSelected`.
  const [wasEnabled, setWasEnabled] = React.useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    if (!enabled) setAt(null);
  }

  // Two module-level singletons can't read this context, so they're told: the tram store (its own
  // polling) and the app clock (read outside React by the marker layer). An effect rather than `setAt`,
  // so the snap-back above takes the same path.
  React.useEffect(() => {
    setClockFrozenAt(at);
    setTramHistoryAt(at);
  }, [at]);

  return React.useMemo(() => ({ at, setAt, coverage }), [at, coverage]);
}
