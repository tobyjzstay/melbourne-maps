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
    // Plain flow, both collapsed and expanded. An open mode renders ALL its routes and the panel's own
    // list is the single scroll region — the other modes' headers sit above and below and scroll away
    // normally rather than being held on screen.
    //
    // This replaced a two-scroll-region design where the open mode claimed the leftover height
    // (min-h-0 flex-1), scrolled its rows inside itself, and kept every collapsed header visible. It cost
    // more than it bought: with ten headers taking 480px, flex had nothing left to give below a ~700px
    // panel and the rows region shrank to 64px, then to 0 — opening a mode showed none of its routes.
    <div className="flex flex-col">
      <div
        // The whole header toggles the mode, so it needs to LOOK clickable: pointer + a hover fill, like
        // the route rows below it. Expanded, it takes the panel's own translucent treatment (bg-*/80).
        //
        // Expanded, it STICKS to the top of the list, so the open mode can be collapsed again at any
        // scroll position instead of having to scroll back up to find its header.
        //
        // Which is why the expanded background is OPAQUE while the collapsed one isn't. The rows now
        // scroll in the same region as this header (there is no nested scroller any more), so they pass
        // directly behind it — and at 80% they ghosted straight through. Backdrop blur can't rescue it:
        // a nested backdrop-filter cannot blur past the panel's own, which is a backdrop root. Hover and
        // focus stay opaque too, and lighten rather than darken, because the usual `bg-hover` tint is
        // itself semi-transparent and would reopen the same hole.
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
            ? "sticky top-0 z-20 bg-ptv-black-20 hover:bg-ptv-black-10 focus-visible:bg-ptv-black-10"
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
          <span className="truncate text-base compact:text-sm font-semibold">
            {name}
          </span>
          <span className="shrink-0 text-sm tabular-nums opacity-80 compact:text-xs">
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
      {/* Every route, in full. No inner scroller and no height cap: the panel's list scrolls, and the
          rows are inset by ITS px-2, so they need no scrollbar clearance of their own. */}
      {expanded && children}
    </div>
  );
}
