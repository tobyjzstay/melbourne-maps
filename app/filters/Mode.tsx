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
  checked: boolean;
  children: React.ReactNode;
  count: number;
  expanded: boolean;
  indeterminate: boolean;
  name: string;
  networkActive?: boolean;
  onToggle: () => void;
  onToggleAll: () => void;
  onToggleNetwork?: () => void;
  onToggleTrack?: () => void;
  // No toggleable routes to act on.
  toggleDisabled?: boolean;
  trackActive?: boolean;
}) {
  const mode = MODES.find((m) => m.label === name);

  const { color, image } = mode ?? {};

  return (
    // Plain flow: an open mode renders all its routes and the panel's list is the single scroll region. A
    // nested scroller for the open mode shrank to 0px below a ~700px panel once ten headers took 480px.
    <div className="flex flex-col">
      <div
        // The whole header toggles the mode, so it looks clickable (pointer, hover fill). Expanded, it
        // sticks to the top so the mode can be collapsed at any scroll position, and is opaque because the
        // rows scroll directly behind it: at 80% they ghosted through, and a nested backdrop-filter can't
        // blur past the panel's own. Hover/focus lighten rather than use the semi-transparent `bg-hover`.
        //
        // The keydown ignores events from the nested checkbox, so Space toggles only that. focus-visible,
        // not focus, so the tint doesn't linger under the pointer after a click.
        aria-expanded={expanded}
        className={cn(
          "flex cursor-pointer items-center gap-2 px-2 py-2 transition md:-mx-2",
          expanded
            ? "sticky top-0 z-20 bg-ptv-black-20 hover:bg-ptv-black-10 focus-visible:bg-ptv-black-10"
            : "hover:bg-hover/80 focus-visible:bg-focus/80",
        )}
        onClick={onToggle}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onToggle();
          }
        }}
        // md:-mx-2 bleeds the header full-width on md+ so the sticky expanded band spans the panel edge to
        // edge (hence square corners). Mobile modes drill into a page instead.
        role="button"
        tabIndex={0}
      >
        <Checkbox
          checked={checked}
          disabled={toggleDisabled}
          indeterminate={indeterminate}
          label={`Show or hide all ${name}`}
          onChange={onToggleAll}
        />
        <span className="flex min-w-0 flex-1 items-center gap-2 text-left">
          {image && (
            // A CSS-masked SVG tinted via backgroundColor, which next/image can't do.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              alt=""
              className="vehicle-pictogram size-8 shrink-0 select-none"
              src={`/pictograms/${image}.svg`}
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
            active={trackActive}
            label={`${trackActive ? "Hide" : "Show"} tracks`}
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
            active={networkActive}
            label={`${networkActive ? "Hide" : "Show"} network`}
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
            className={cn("transition", expanded && "rotate-90")}
            icon={ChevronRight}
          />
        </span>
      </div>
      {/* No inner scroller or height cap: the panel's list scrolls, and its px-2 insets the rows. */}
      {expanded && children}
    </div>
  );
}
