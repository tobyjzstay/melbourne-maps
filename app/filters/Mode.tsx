import { ChevronRight, Network, TrainTrack } from "lucide-react";
import { Checkbox } from "../components/Checkbox";
import { Icon } from "../components/Icon";
import { IconButton } from "../components/IconButton";
import { cn } from "../lib/cn";
import { MODES } from "../lib/modes";

export function Mode({
  name,
  count,
  checked,
  indeterminate,
  onToggleAll,
  toggleDisabled = false,
  networkActive,
  onToggleNetwork,
  trackActive,
  onToggleTrack,
  expanded,
  onToggle,
  children,
}: {
  name: string;
  count: number;
  checked: boolean;
  indeterminate: boolean;
  onToggleAll: () => void;
  // Disable the "show/hide all" checkbox when the mode has no toggleable routes to act on (e.g. the
  // "Active today" filter left it with none) — there's nothing for it to check or uncheck.
  toggleDisabled?: boolean;
  networkActive?: boolean;
  onToggleNetwork?: () => void;
  trackActive?: boolean;
  onToggleTrack?: () => void;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const mode = MODES.find((m) => m.label === name);

  const { color, image } = mode ?? {};

  return (
    // Expanded, the mode claims the space the collapsed headers don't need (min-h-0 flex-1) and its rows
    // scroll INSIDE it, below the header — so they're clipped at the header's bottom edge instead of
    // sliding behind it. That's what lets the header be translucent: with the old single scroll region the
    // rows passed underneath and ghosted through the 20% that's see-through, and no amount of backdrop
    // blur hid them (a nested backdrop-filter can't blur past the panel's own, which is a backdrop root).
    <div className={cn("flex flex-col", expanded && "min-h-0 flex-1")}>
      <div
        // The whole header toggles the mode, so it needs to LOOK clickable: pointer + a hover fill, like
        // the route rows below it. Expanded, it takes the panel's own translucent treatment (bg-*/80).
        // No backdrop blur and no sticky offset are needed to keep it legible: the expanded rows live in
        // their OWN scroll region below (see the wrapper), so they're clipped at this header's bottom edge
        // and never pass behind it. `sticky top-0` is kept only for the degraded case where the outer list
        // itself has to scroll (a viewport too short for all ten collapsed headers).
        // role/tabIndex/keydown make it reachable and operable from the keyboard — without a tab stop
        // there'd be nothing for a focus style to attach to. The keydown is guarded on the event target
        // so Space on the nested checkbox toggles the checkbox only, never the accordion as well.
        // focus-visible (not focus, as the older list rows use): this header is a full-width surface that
        // stays put when clicked, so a plain :focus tint would linger under the pointer after every click.
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggle();
          }
        }}
        // px-2 insets the header content on every layout. md:-mx-2 additionally bleeds the header box
        // full-width on md+ so its sticky expanded background spans the panel edge-to-edge; mobile modes
        // drill into a page (never expand inline), so there's no full-bleed background to do there.
        // Square, not rounded: the header is full-bleed on md+ (md:-mx-2) and its expanded state is a
        // sticky band spanning the panel edge to edge, so rounded corners would cut into that band.
        className={cn(
          "flex cursor-pointer items-center gap-2 px-2 py-2 transition md:-mx-2",
          expanded
            ? "sticky top-0 z-20 bg-ptv-black-20/80 hover:bg-hover/80 focus-visible:bg-focus/80"
            : "hover:bg-hover/80 focus-visible:bg-focus/80",
        )}
        onClick={onToggle}
      >
        <Checkbox
          checked={checked}
          indeterminate={indeterminate}
          onChange={onToggleAll}
          disabled={toggleDisabled}
          label={`Show or hide all ${name}`}
        />
        <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
          {image && (
            // CSS-masked local SVG pictogram tinted via backgroundColor; next/image can't mask it and
            // offers no benefit here.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`/pictograms/${image}.svg`}
              alt=""
              className="vehicle-pictogram size-8 shrink-0 select-none"
              style={{
                backgroundColor: color,
              }}
            />
          )}
          <span className="truncate text-base md:text-sm font-semibold">
            {name}
          </span>
          <span className="shrink-0 text-sm tabular-nums opacity-80 md:text-xs">
            {count}
          </span>
        </span>
        {onToggleTrack && (
          <IconButton
            label={`${trackActive ? "Hide" : "Show"} tracks`}
            active={trackActive}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTrack();
            }}
          >
            <Icon icon={TrainTrack} />
          </IconButton>
        )}
        {onToggleNetwork && (
          <IconButton
            label={`${networkActive ? "Hide" : "Show"} network`}
            active={networkActive}
            onClick={(e) => {
              e.stopPropagation();
              onToggleNetwork();
            }}
          >
            <Icon icon={Network} />
          </IconButton>
        )}
        <span
          aria-label={expanded ? "Collapse" : "Expand"}
          className="shrink-0"
        >
          <Icon
            icon={ChevronRight}
            control
            className={cn("transition", expanded && "rotate-90")}
          />
        </span>
      </div>
      {expanded && (
        // pr-1 keeps the rows (and their expand chevrons) off the scrollbar, the same 4px StopTimeline /
        // ServicesBoard / Platforms use. Only needed on the right: the rows' own -mx-2 bleed is symmetric
        // within whatever content box this gives them, so the left edge is unaffected. The drill pages
        // get their clearance from their px-2 instead — this scroller has no padding of its own, which is
        // why the rows reached its scrollbar.
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">{children}</div>
      )}
    </div>
  );
}
