import { ChevronRight, Route as RouteIcon, TrainTrack } from "lucide-react";
import React from "react";
import { MODES } from "../lib/modes";

export function ModeSection({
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
      {/* Only one mode is open at a time (accordion), so its long list is the only
          thing to scroll. While it's open, pin its header to the top (solid bg so
          rows pass cleanly behind it) as a one-click way to collapse back to the
          full mode menu. Collapsed headers scroll normally. */}
      <div
        className={`${expanded ? "sticky top-0 z-20 bg-zinc-900" : ""} flex w-full items-center gap-2 px-2 py-2`}
        onClick={onToggle}
      >
        <input
          ref={checkboxRef}
          type="checkbox"
          checked={checked}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleAll()}
          aria-label={`Show or hide all ${name}`}
          className="h-4 w-4 shrink-0 accent-emerald-600"
        />
        <span className="flex flex-1 items-center gap-2 text-left">
          {image && (
            <img
              src={`/pictograms/${image}.svg`}
              alt=""
              className="vehicle-pictogram size-8 shrink-0"
              style={{
                backgroundColor: color,
              }}
            />
          )}
          <span className="text-sm font-semibold">{name}</span>
          <span className="text-xs tabular-nums opacity-80">{count}</span>
        </span>
        {onToggleTrack && (
          <button
            aria-label={`${trackActive ? "Hide" : "Show"} tracks`}
            aria-pressed={trackActive}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${trackActive ? "" : "opacity-50"}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleTrack();
            }}
            title={`${trackActive ? "Hide" : "Show"} tracks`}
            type="button"
          >
            <TrainTrack className="size-4" />
          </button>
        )}
        {onToggleNetwork && (
          <button
            aria-label={`${networkActive ? "Hide" : "Show"} network`}
            aria-pressed={networkActive}
            className={`shrink-0 rounded p-1 transition hover:bg-hover ${networkActive ? "" : "opacity-50"}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleNetwork();
            }}
            title={`${networkActive ? "Hide" : "Show"} network`}
            type="button"
          >
            <RouteIcon className="size-4" />
          </button>
        )}
        <span aria-label={expanded ? "Collapse" : "Expand"} className="shrink-0">
          <ChevronRight className={`size-4 transition ${expanded ? "rotate-90" : ""}`} />
        </span>
      </div>
      {expanded && children}
    </>
  );
}
