import { ChevronRight } from "lucide-react";
import React from "react";
import { COLORS } from "../constants";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

// PTV "hatch device" (Master Style Guide 4.0, 10.2.9.x): white 45° hatches on the alert colour, above a
// solid coloured bar with a label (+ chevron when it's an expandable accordion header). `count` drives the
// label — "<count> disruptions" (pluralised for the count), or the bare "Disruption" category label when
// there are none. With none there's nothing to open, so the chevron is hidden regardless of the `chevron`
// prop, and the caller passes no `onClick` (it renders as a static div, not a button). `open` rotates the
// chevron; `chevron` (default true) hides it where tapping selects a tab rather than expanding (merged).
//
// `upcoming` = nothing in the count is affecting services YET (all scheduled for later). The alert colour
// is reserved for things happening now, so the device drops to grey and the label says so ("3 upcoming
// disruptions") — the banner still informs, but stops competing with live alerts for attention.
// Deliberately NOT "planned": across PTV, transport.vic and V/Line "planned" means planned WORKS (the
// nature of the disruption, as opposed to an unplanned incident), which is a different axis from whether
// it has started. "Upcoming" leaves that word free to mean what riders already read it as.
const VARIANTS = {
  disruption: {
    color: "var(--color-alert-disruption)",
    zeroLabel: "Disruption",
    noun: "disruption",
  },
  "special-event": {
    color: "var(--color-alert-special-event)",
    zeroLabel: "Special Event",
    noun: "special event",
  },
} as const;

// Grey stand-in for the alert colour when nothing in the count has started yet (see `upcoming`).
const UPCOMING_COLOR = "var(--color-ptv-mid-grey)";

const SIZE = 12;

export function Hatch({
  className,
  count,
  variant,
  open,
  onClick,
  chevron = true,
  upcoming = false,
}: {
  className?: string;
  count: number;
  variant: keyof typeof VARIANTS;
  open?: boolean;
  onClick?: () => void;
  chevron?: boolean;
  upcoming?: boolean;
}) {
  const { color: alertColor, zeroLabel, noun } = VARIANTS[variant];
  const color = upcoming ? UPCOMING_COLOR : alertColor;
  const label =
    count === 0
      ? zeroLabel
      : `${count} ${upcoming ? "upcoming " : ""}${noun}${count === 1 ? "" : "s"}`;
  const ref = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(0);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setWidth(entries[0].contentRect.width);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const fit = Math.floor(width / SIZE);
  const tiles = fit < 1 ? 0 : fit % 2 === 0 ? fit - 1 : fit;
  const stripes = [];
  if (tiles > 0) {
    stripes.push(
      <polygon
        key="start"
        points={`0,0 ${SIZE},0 0,${SIZE}`}
        fill={COLORS.white}
      />,
    );
    for (let j = 1; j <= tiles - 2; j += 2) {
      const r = (j + 1) * SIZE;
      stripes.push(
        <polygon
          key={j}
          points={`${r - SIZE},${SIZE} ${r},0 ${r + SIZE},0 ${r},${SIZE}`}
          fill={COLORS.white}
        />,
      );
    }
  }

  // Nothing to open with a zero count → never show the disclosure caret.
  const showChevron = chevron && count > 0;
  const content = (
    <>
      <div
        ref={ref}
        aria-hidden
        className="w-full"
        style={{ height: SIZE, backgroundColor: color }}
      >
        <svg
          width={width}
          height={SIZE}
          viewBox={`0 0 ${width} ${SIZE}`}
          className="block"
        >
          {stripes}
        </svg>
      </div>
      <div
        className="flex items-center gap-1 px-2 py-1 text-white"
        style={{ backgroundColor: color }}
      >
        <span className="flex-grow truncate text-left compact:text-sm font-semibold">
          {label}
        </span>
        {showChevron && (
          <Icon
            icon={ChevronRight}
            className={cn("shrink-0 transition", open && "rotate-90")}
          />
        )}
      </div>
    </>
  );

  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={!!open}
      // Interactive affordance. The bars set their own backgroundColor inline, so a `hover:bg-*` fill on
      // the button would sit behind them and never show — darken the whole device with a filter instead.
      // cursor-pointer is explicit because Tailwind v4 gives <button> `cursor: default`.
      className={cn(
        "block w-full cursor-pointer transition hover:brightness-95 focus-visible:brightness-95",
        className,
      )}
    >
      {content}
    </button>
  ) : (
    <div className={cn("w-full", className)}>{content}</div>
  );
}
