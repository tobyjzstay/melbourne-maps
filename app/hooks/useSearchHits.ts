import type { SearchHit, SearchKind } from "@/types/search";
import React from "react";
import { getSearchHits, peekSearchHits } from "../util";

const EMPTY: SearchHit[] = [];

/**
 * Routes, rail stations and stops matching a query, from /api/search.
 *
 * `kind` is null for the one category the server has no answer for — vehicles, which the search bar
 * matches locally against the realtime poll and the fleet roster. Passing null parks this hook rather
 * than making the caller branch around it.
 *
 * The last answer is kept until the next one lands, so the list does not blink empty between
 * keystrokes; `loading` is simply "the answer we hold is not for the query we are showing", derived
 * rather than set, so nothing has to be written back to state before the fetch resolves.
 *
 * Typing is debounced, but only when there is something to wait for: a query already in the cache is
 * returned on the spot, so backspacing through a word never stalls behind a timer for an answer that
 * is already held. Without the debounce, "moreland" was eight requests.
 *
 * No AbortController: the answers are cached per query (see getSearchHits) and a few hundred bytes
 * each, and tryFetch SHARES an in-flight GET between callers — so aborting one keystroke's request
 * could cancel another's. A stale answer is dropped on arrival instead, which is the part that
 * actually matters.
 */
// Long enough that a word is one request rather than one per letter, short enough that the list
// still feels like it is keeping up — the input itself never waits on this (see useDeferredValue).
const DEBOUNCE_MS = 180;

export function useSearchHits(
  query: string,
  kind: SearchKind | null,
): { hits: SearchHit[]; loading: boolean } {
  const trimmed = query.trim();
  // One key for "what is being asked", so the effect re-runs on either half and the answer can say
  // which question it answers.
  const asked = kind && trimmed ? `${kind}\u001f${trimmed}` : null;
  const [answer, setAnswer] = React.useState<{
    for: string;
    hits: SearchHit[];
  } | null>(null);

  // Already held? Then there is nothing to fetch and nothing to wait for.
  const held = asked && kind ? peekSearchHits(trimmed, kind) : null;

  React.useEffect(() => {
    if (!asked || !kind || peekSearchHits(trimmed, kind)) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void getSearchHits(trimmed, kind).then((response) => {
        if (!cancelled)
          setAnswer({ for: asked, hits: response?.hits ?? EMPTY });
      });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [asked, trimmed, kind]);

  if (!asked) return { hits: EMPTY, loading: false };
  if (held) return { hits: held.hits, loading: false };
  // Hold the last answer on screen until the next one lands, so the list doesn't blink empty.
  return { hits: answer?.hits ?? EMPTY, loading: answer?.for !== asked };
}
