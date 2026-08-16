import { ChevronRight, Route as RouteIcon, TrainTrack } from "lucide-react";
import React from "react";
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
  networkActive?: boolean;
  onToggleNetwork?: () => void;
  trackActive?: boolean;
  onToggleTrack?: () => void;
  expanded: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const checkboxRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (checkboxRef.current) checkboxRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const mode = MODES.find((m) => m.label === name);

  const { color, image } = mode ?? {};

  return (
    <>
      <div
        className={`${expanded ? "sticky top-0 z-20 bg-ptv-black-20" : ""} -mx-2 flex items-center gap-2 px-2 py-2`}
        onClick={onToggle}
      >
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={checked}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleAll()}
          aria-label={`Show or hide all ${name}`}
          className="h-4 w-4 shrink-0 accent-accent"
        />
        <span className="flex flex-1 items-center gap-2 text-left">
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
          <span className="text-sm font-semibold">{name}</span>
          <span className="text-xs tabular-nums opacity-80">{count}</span>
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
            <Icon icon={RouteIcon} />
          </IconButton>
        )}
        <span
          aria-label={expanded ? "Collapse" : "Expand"}
          className="shrink-0"
        >
          <Icon
            icon={ChevronRight}
            className={cn("transition", expanded && "rotate-90")}
          />
        </span>
      </div>
      {expanded && children}
    </>
  );
}
