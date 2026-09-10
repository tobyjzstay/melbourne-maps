import { Loader2 } from "lucide-react";
import { cn } from "../lib/cn";

// A row of clickable section labels styled exactly like the desktop section Headings (text-xs, medium,
// uppercase, tracked) — used on the merged layouts to switch between stacked sections instead of the
// draggable split. The active label reads like a heading (heading colour); the others are dimmed
// (subheading).
//
// Always ONE line. It used to carry trailing content (`right`, the source badge) and would split into two
// rows when that didn't fit, which made the row's height content-dependent — and in the mobile sheet a
// taller row shifted the list below it, so the sheet had to re-measure and the panel visibly resized on a
// tab switch. With the badge gone there's nothing to trail the tabs, so the row is a fixed single line and
// all of that machinery (the width measuring, the stacked mode, the sheet remeasure nudge) went with it.
// Too many tabs to fit now simply scroll horizontally.
export function SegmentTabs<T extends string>({
  tabs,
  value,
  onChange,
  loading = false,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
  // The active tab's content is still arriving — the merged-layout equivalent of Heading's spinner, since
  // this row IS the section header here. Safe to sit in the row (unlike the source badge that used to):
  // it's a fixed 12px glyph, so it can't widen the row into the two-line wrap that used to resize the
  // sheet on a tab switch.
  loading?: boolean;
}) {
  return (
    // Two boxes, deliberately: the SCROLLER holds only the tabs, and the spinner sits outside it. Putting
    // the spinner inside added its 12px glyph plus a 12px gap to the scrollable content, which was enough
    // to tip a full tab row into overflow and show the global 8px horizontal scrollbar. Out here it can't
    // affect the scroll width at all, and ml-auto still pins it to the right edge when the tabs don't
    // fill the row. min-w-0 lets the scroller shrink so the spinner always has room.
    <div className="flex shrink-0 items-center gap-3 text-sm font-medium uppercase tracking-wide compact:text-xs">
      <div className="scrollbar-none flex min-w-0 items-center gap-3 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => onChange(tab.key)}
            // uppercase on the button itself: form controls reset text-transform, so they don't inherit the
            // row's. shrink-0/nowrap so labels stay whole and scroll rather than compressing.
            className={cn(
              "shrink-0 cursor-pointer whitespace-nowrap uppercase transition-colors",
              value === tab.key
                ? "text-heading"
                : "text-subheading hover:text-heading",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      {loading && (
        <Loader2
          aria-hidden
          className="ml-auto size-3 shrink-0 animate-spin text-subheading"
        />
      )}
    </div>
  );
}
