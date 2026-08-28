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
    <>
      <div
        // px-2 insets the header content on every layout. md:-mx-2 additionally bleeds the header box
        // full-width on md+ so its sticky expanded background spans the panel edge-to-edge; mobile modes
        // drill into a page (never expand inline), so there's no full-bleed background to do there.
        className={`${expanded ? "sticky top-0 z-20 bg-ptv-black-20" : ""} flex items-center gap-2 px-2 py-2 md:-mx-2`}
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
      {expanded && children}
    </>
  );
}
