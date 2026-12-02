import { Feed } from "@/types/feed";
import { Stop } from "@/types/stop";
import React from "react";
import { Heading } from "../components/Heading";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { platformStops } from "../lib/rail-stations";

// Re-exported because the station panel imports it alongside <Platforms />.
export { platformStops };
import { StopIcon } from "../components/StopIcon";
// MAX_LIST_ROWS rows, then scroll, as in every layout (see Connections). In CSS because a row is 32px for a
// finger and 24px for a mouse (the `compact:` variant in globals.css); --list-row-h is the rendered height.
const MAX_HEIGHT = "calc(var(--list-rows) * var(--list-row-h))";

function PlatformRow({
  stop,
  onSelect,
}: {
  onSelect: (stop: Stop) => void;
  stop: Stop;
}) {
  const select = () => onSelect(stop);
  return (
    <li
      // px-2 re-insets the content to the padded header while the fill spans the bled (-mx-2) <ol>. One list row
      // tall (--list-row-h, see globals.css) plus padding, like every list row and DepartureRow.
      className="group flex min-h-(--list-row-h) py-1 compact:py-0.5 cursor-pointer items-center gap-2 rounded px-2 hover:bg-hover focus:bg-focus"
      onClick={select}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select();
        }
      }}
      role="button"
      tabIndex={0}
    >
      {/* Steps with the row, like the route badges (see useRowIconSize): 20px beside 14px text in a 32px row,
          16px beside 12px text in a 24px one. */}
      <StopIcon className="size-5 shrink-0 compact:size-4" feed={Feed.Train} />
      <Marquee className="min-w-0 flex-1 text-sm font-semibold compact:text-xs">
        Platform {stop.platformCode}
      </Marquee>
    </li>
  );
}

// A parent rail station's platforms as clickable rows. Its own Section on desktop; in the merged layouts it
// is the station board's last tab (`bare`). Renders nothing with no coded platforms (see platformStops).
export function Platforms({
  stops,
  onSelect,
  bare = false,
}: {
  // Just the scrollable list, without the Section/heading, for a merged tab.
  bare?: boolean;
  onSelect: (stop: Stop) => void;
  stops: Stop[];
}) {
  const platforms = React.useMemo(() => platformStops(stops), [stops]);
  if (platforms.length === 0) return null;

  const rows = platforms.map((s) => (
    <PlatformRow key={s.id} onSelect={onSelect} stop={s} />
  ));

  return bare ? (
    <ol
      // -mx-2 bleeds the list past the container padding so rows fill full-width. 8px trailing space, matching
      // the other bare lists.
      className="-mx-2 overflow-y-auto pr-1"
      data-snap-list
      style={{ paddingBottom: "8px" }}
    >
      {rows}
    </ol>
  ) : (
    <Section className="min-h-0 shrink-0">
      <Heading>Platforms</Heading>
      {/* Capped so a long list (e.g. Flinders St) never squeezes the board. */}
      <ol
        className="-mx-2 overflow-y-auto pr-1"
        data-snap-list
        style={{ maxHeight: MAX_HEIGHT }}
      >
        {rows}
      </ol>
    </Section>
  );
}
