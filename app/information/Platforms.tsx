import { Feed } from "@/types/feed";
import { Stop } from "@/types/gtfs";
import React from "react";
import { Heading } from "../components/Heading";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { isRailReplacementStop } from "../lib/stop-name";
import { StopIcon } from "../stop-icon";
import { MAX_LIST_ROWS } from "./useResizableSecondary";

// One platform row's desktop height (min-h-8 md:min-h-6 → 24px on desktop, where this cap applies —
// platforms nest under the station like route variants); MAX_LIST_ROWS of these caps the list. See Connections.
const ROW_H = 24;
const MAX_HEIGHT = MAX_LIST_ROWS * ROW_H;

// Numeric order for a platform code, keeping "9" before "10". Codeless/alpha codes sort last.
function platformOrder(code: string | undefined): number {
  const n = parseInt(code ?? "", 10);
  return Number.isNaN(n) ? Number.MAX_SAFE_INTEGER : n;
}

// The child platforms of a parent station that carry a real platform_code, sorted by number. Exported
// so callers can tell whether there are any before rendering a tab/section: many stations (e.g. Southern
// Cross) have no per-platform codes in the feed, so they get no Platforms list. Rail-replacement stops
// carry a bogus code ("Replacement bus") and are excluded.
export function platformStops(stops: Stop[] | undefined): Stop[] {
  if (!stops) return [];
  return stops
    .filter((s) => !!s.platform_code && !isRailReplacementStop(s.stop_name))
    .sort(
      (a, b) => platformOrder(a.platform_code) - platformOrder(b.platform_code),
    );
}

function PlatformRow({
  stop,
  onSelect,
}: {
  stop: Stop;
  onSelect: (stop: Stop) => void;
}) {
  const select = () => onSelect(stop);
  return (
    <li
      // px-2 re-insets the content to line up with the padded header; the fill spans full-width because
      // the <ol> is bled past the container padding (-mx-2). Matches DepartureRow.
      // Platform rows nest under the station like route variants: 32px touch target on the mobile sheet
      // (min-h-8), compact 24px on tablet/desktop (md:min-h-6). Content-driven above that.
      className="group flex min-h-8 md:min-h-6 cursor-pointer items-center gap-2 rounded px-2 py-1 hover:bg-hover focus:bg-focus"
      role="button"
      tabIndex={0}
      onClick={select}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          select();
        }
      }}
    >
      <StopIcon feed={Feed.Train} className="size-4 shrink-0" />
      <Marquee className="min-w-0 flex-1 text-sm font-semibold md:text-xs">
        Platform {stop.platform_code}
      </Marquee>
    </li>
  );
}

// The platforms of a parent rail station, as clickable rows (each selects that platform stop). Mirrors
// Connections: on desktop it's its own Section; in the merged layouts (tablet / mobile sheet) it folds
// into the station departures board as the last tab (`bare`). Renders nothing when the station has no
// coded platforms — see platformStops.
export function Platforms({
  stops,
  onSelect,
  bare = false,
}: {
  stops: Stop[];
  onSelect: (stop: Stop) => void;
  // Drops the Section/heading and returns just the (scrollable) list — for use as a merged tab, where
  // the tab label already says "Platforms".
  bare?: boolean;
}) {
  const platforms = React.useMemo(() => platformStops(stops), [stops]);
  if (platforms.length === 0) return null;

  const rows = platforms.map((s) => (
    <PlatformRow key={s.stop_id} stop={s} onSelect={onSelect} />
  ));

  return bare ? (
    <ol
      data-snap-list
      // -mx-2: bleed the list past the container padding so rows fill full-width. Capped at 5 rows then
      // scroll (see Connections). 8px trailing space, matching the other bare lists.
      className="-mx-2 overflow-y-auto pr-1"
      style={{ paddingBottom: "8px" }}
    >
      {rows}
    </ol>
  ) : (
    <Section className="min-h-0 shrink-0">
      <Heading>Platforms</Heading>
      {/* Capped at 5 rows then scroll, so a long list (e.g. Flinders St) never squeezes the board. */}
      <ol
        data-snap-list
        className="-mx-2 overflow-y-auto pr-1"
        style={{ maxHeight: MAX_HEIGHT }}
      >
        {rows}
      </ol>
    </Section>
  );
}
