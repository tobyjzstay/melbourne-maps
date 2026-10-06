import type { SearchHit, SearchKind } from "@/types/search";
import React from "react";
import { getSearchHits, peekSearchHits } from "../util";

const EMPTY: SearchHit[] = [];

// Long enough that a word is one request rather than one per letter, short enough that the list still
// feels like it is keeping up — the input itself never waits on this (see useDeferredValue).
const DEBOUNCE_MS = 180;

/** The pages held for one query, concatenated. */
type Answer = {
  /** The `asked` key these rows answer. */
  for: string;
  hits: SearchHit[];
  /** How many matched in total, which is how the list knows whether to keep scrolling. */
  total: number;
};

/**
 * Routes, rail stations and stops matching a query, from /api/search, a page at a time.
 *
 * `kind` is null for a category with no server half, which parks the hook rather than making the
 * caller branch around it.
 *
 * Typing is debounced, but only when there is something to wait for: a page already in the cache is
 * returned on the spot, so backspacing through a word never stalls behind a timer for an answer
 * already held. Without the debounce, "moreland" was eight requests.
 *
 * PAGES ACCUMULATE. `loadMore` asks for the rows after the ones held and appends them; a new query
 * starts again from the first page. The next page's offset is simply how many rows are already held,
 * so the server's page size stays the server's business. Its ordering is total — the sort ends on a
 * stable key — so a page can neither repeat nor skip a row from the one before it.
 *
 * No AbortController: answers are cached per query and page and are a few hundred bytes each, and
 * tryFetch SHARES an in-flight GET between callers — so aborting one keystroke's request could cancel
 * another's. A stale answer is dropped on arrival instead, which is the part that actually matters.
 */
export function useSearchHits(
  query: string,
  kind: SearchKind | null,
): {
  /** The query `hits` actually answer, which while loading is the PREVIOUS one. A caller that mixes
   *  its own locally-matched rows in has to match them against this, not against what the user has
   *  typed — merging a stale live list with a fresh local one showed 1,223 vehicles for a query with
   *  63. */
  answered: string;
  /** More to come: the list can keep scrolling. */
  hasMore: boolean;
  hits: SearchHit[];
  loading: boolean;
  /** Append the next page. Safe to call repeatedly — one is never asked for twice at once. */
  loadMore: () => void;
  total: number;
} {
  const trimmed = query.trim();
  // One key for "what is being asked", so the effect re-runs on either half and the answer can say
  // which question it answers.
  const asked = kind && trimmed ? `${kind}\u001f${trimmed}` : null;
  const [answer, setAnswer] = React.useState<Answer | null>(null);
  // The offset a request is out for, so a scroll that fires twice only asks once.
  const fetching = React.useRef<string | null>(null);

  // The first page, if it is already held — then there is nothing to fetch and nothing to wait for.
  const held = asked && kind ? peekSearchHits(trimmed, kind) : null;

  React.useEffect(() => {
    if (!asked || !kind || peekSearchHits(trimmed, kind)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void getSearchHits(trimmed, kind).then((response) => {
        if (cancelled || !response) return;
        setAnswer({ for: asked, hits: response.hits, total: response.total });
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [asked, trimmed, kind]);

  // What is on screen: the accumulated pages for this query, else its cached first page.
  const current: Answer | null =
    answer?.for === asked
      ? answer
      : held && asked
        ? { for: asked, hits: held.hits, total: held.total }
        : null;

  // Not memoised deliberately — it closes over `current`, and an identity that changed only when the
  // rows did would be a lie about when it is safe to call.
  const loadMore = () => {
    if (!asked || !kind || !current) return;
    const offset = current.hits.length;
    if (offset >= current.total) return;
    const token = `${asked}\u001f${offset}`;
    if (fetching.current === token) return;
    fetching.current = token;
    void getSearchHits(trimmed, kind, offset).then((response) => {
      fetching.current = null;
      if (!response) return;
      setAnswer((previous) => {
        // Append to whatever is held for THIS query; a query change mid-flight discards the page.
        const base = previous?.for === asked ? previous.hits : current.hits;
        if (base.length !== offset) return previous;
        return {
          for: asked,
          hits: [...base, ...response.hits],
          total: response.total,
        };
      });
    });
  };

  if (!asked)
    return {
      answered: "",
      hasMore: false,
      hits: EMPTY,
      loading: false,
      loadMore,
      total: 0,
    };
  return {
    answered: current ? trimmed : (answer?.for.split("\u001f")[1] ?? ""),
    hasMore: !!current && current.hits.length < current.total,
    // Hold the last answer on screen until the next one lands, so the list doesn't blink empty.
    hits: current?.hits ?? answer?.hits ?? EMPTY,
    loading: !current,
    loadMore,
    total: current?.total ?? answer?.total ?? 0,
  };
}
