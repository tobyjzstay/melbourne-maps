"use client";

import React from "react";
import { Panel } from "./components/Panel";
import { SearchBar } from "./filters/SearchBar";
import { setSearchHeight } from "./useLayoutMode";

export function FloatingSearch() {
  const [focused, setFocused] = React.useState(false);
  // On the wrapper, not the Panel (which takes no ref) — same height either way: the wrapper is a
  // padding-less flex container whose only child is the card.
  const cardRef = React.useRef<HTMLDivElement>(null);

  // Publish the card's height so map fits reserve the top of the band it sits in (see getFitPadding) —
  // otherwise a focused stop/route can be panned to underneath it. Only while COLLAPSED: an open results
  // dropdown grows the card to nearly the viewport height, and reserving that would leave a fit no room.
  // Selecting a result closes the dropdown, so a fit that follows sees the collapsed height.
  React.useEffect(() => {
    const card = cardRef.current;
    if (!card || focused) {
      setSearchHeight(null);
      return;
    }
    const publish = () => setSearchHeight(card.offsetHeight);
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(card);
    return () => {
      observer.disconnect();
      setSearchHeight(null);
    };
  }, [focused]);

  return (
    <div
      ref={cardRef}
      className="pointer-events-none absolute left-[calc(var(--panel-width)+2*var(--panel-gap))] right-(--panel-gap) top-(--panel-gap) z-20 flex justify-center lg:static lg:inset-auto lg:z-auto lg:min-w-0 lg:flex-1"
    >
      <Panel
        className="pointer-events-auto flex w-full max-w-120 flex-col overflow-hidden"
        flow
      >
        <SearchBar
          className="select-text"
          focused={focused}
          setFocused={setFocused}
        />
      </Panel>
    </div>
  );
}
