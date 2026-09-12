import { ChevronRight } from "lucide-react";
import React from "react";
import { COLORS } from "../constants";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

const VARIANTS = {
  disruption: {
    color: "var(--color-alert-disruption)",
    countLabel: "disruption",
    titleLabel: "Disruption",
  },
  "special-event": {
    color: "var(--color-alert-special-event)",
    countLabel: "special event",
    titleLabel: "Special Event",
  },
} as const;

const ALTERNATE_COLOR = COLORS.white;
const UPCOMING_COLOR = "var(--color-ptv-mid-grey)";

const SIZE = 12;

export function Alert({
  chevron = true,
  className,
  count,
  onClick,
  open,
  upcoming = false,
  variant,
}: {
  chevron?: boolean;
  className?: string;
  count: number;
  onClick?: () => void;
  open?: boolean;
  upcoming?: boolean;
  variant: keyof typeof VARIANTS;
}) {
  const { color, countLabel, titleLabel } = VARIANTS[variant];
  const backgroundColor = upcoming ? UPCOMING_COLOR : color;
  const label =
    count === 0
      ? titleLabel
      : `${count} ${upcoming ? "upcoming " : ""}${countLabel}${count === 1 ? "" : "s"}`;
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
        fill={ALTERNATE_COLOR}
      />,
    );
    for (let j = 1; j <= tiles - 2; j += 2) {
      const r = (j + 1) * SIZE;
      stripes.push(
        <polygon
          key={j}
          points={`${r - SIZE},${SIZE} ${r},0 ${r + SIZE},0 ${r},${SIZE}`}
          fill={ALTERNATE_COLOR}
        />,
      );
    }
  }

  // Nothing to open with a zero count → never show the disclosure caret.
  const showChevron = chevron && count > 0;
  const content = (
    <>
      <div
        aria-hidden
        className="w-full"
        ref={ref}
        style={{ height: SIZE, backgroundColor }}
      >
        <svg
          className="block"
          height={SIZE}
          width={width}
          viewBox={`0 0 ${width} ${SIZE}`}
        >
          {stripes}
        </svg>
      </div>
      <div
        className="flex items-center gap-1 px-2 py-1 text-white"
        style={{ backgroundColor }}
      >
        <span className="flex-grow truncate text-left compact:text-sm font-semibold">
          {label}
        </span>
        {showChevron && (
          <Icon
            className={cn("shrink-0 transition", open && "rotate-90")}
            icon={ChevronRight}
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
