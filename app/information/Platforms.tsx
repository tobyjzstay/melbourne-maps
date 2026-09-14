import { Stop } from "@/types/gtfs";
import { Feed } from "@/types/feed";
import React from "react";
import { Heading } from "../components/Heading";
import { Marquee } from "../components/Marquee";
import { Section } from "../components/Section";
import { isRailReplacementStop } from "../lib/stop-name";
import { StopIcon } from "../components/StopIcon";
// Cap the list at MAX_LIST_ROWS rows, then scroll — the same cap in every layout (see Connections).
// Computed in CSS rather than px here because a row is 32px for a finger and 24px for a mouse, at any
// width (see the `compact:` variant in globals.css): --list-rows is MAX_LIST_ROWS and --list-row-h is the
// height actually rendered, so this cap can't drift from either.
const MAX_HEIGHT = "calc(var(--list-rows) * var(--list-row-h))";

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
    .filter((s) => !!s.platform_code && !isRailReplacementStop(s))
    .sort(
      (a, b) => platformOrder(a.platform_code) - platformOrder(b.platform_code),
    );
}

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
      // px-2 re-insets the content to line up with the padded header; the fill spans full-width because
      // the <ol> is bled past the container padding (-mx-2). Matches DepartureRow.
      // One list row tall: min-h-(--list-row-h) (32px mobile / 24px desktop, see globals.css) + the
      // per-breakpoint padding. Matches every list row.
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
      {/* Steps with the row, like the route badges do (see useRowIconSize): 20px beside 14px text in a
          32px row, 16px beside 12px text in a 24px one. It was a fixed 16px, sized for the compact row
          and lost in the roomy one. */}
      <StopIcon className="size-5 shrink-0 compact:size-4" feed={Feed.Train} />
      <Marquee className="min-w-0 flex-1 text-sm font-semibold compact:text-xs">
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
  // Drops the Section/heading and returns just the (scrollable) list — for use as a merged tab, where
  // the tab label already says "Platforms".
  bare?: boolean;
  onSelect: (stop: Stop) => void;
  stops: Stop[];
}) {
  const platforms = React.useMemo(() => platformStops(stops), [stops]);
  if (platforms.length === 0) return null;

  const rows = platforms.map((s) => (
    <PlatformRow key={s.stop_id} onSelect={onSelect} stop={s} />
  ));

  return bare ? (
    <ol
      // -mx-2: bleed the list past the container padding so rows fill full-width. Capped at 5 rows then
      // scroll (see Connections). 8px trailing space, matching the other bare lists.
      className="-mx-2 overflow-y-auto pr-1"
      data-snap-list
      style={{ paddingBottom: "8px" }}
    >
      {rows}
    </ol>
  ) : (
    <Section className="min-h-0 shrink-0">
      <Heading>Platforms</Heading>
      {/* Capped at 5 rows then scroll, so a long list (e.g. Flinders St) never squeezes the board. */}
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
