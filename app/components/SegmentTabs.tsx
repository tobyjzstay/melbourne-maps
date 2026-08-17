import { ReactNode } from "react";
import { cn } from "../lib/cn";

// A row of clickable section labels styled exactly like the desktop section Headings (text-xs, medium,
// uppercase, tracked) — used on the merged layouts to switch between stacked sections instead of the
// draggable split. The active label reads like a heading (heading colour); the others are dimmed
// (subheading). `right` holds optional trailing content (e.g. the active section's source badge), which
// inherits this row's uppercase/xs styling just as it does inside a desktop Heading.
export function SegmentTabs<T extends string>({
  tabs,
  value,
  onChange,
  right,
}: {
  tabs: { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
  right?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-3 text-sm font-medium uppercase tracking-wide md:text-xs">
      {tabs.map((t) => (
        <button
          key={t.key}
          type="button"
          onClick={() => onChange(t.key)}
          // uppercase on the button itself: form controls reset text-transform, so they don't inherit
          // the row's uppercase the way the badge span does.
          className={cn(
            "uppercase transition-colors",
            value === t.key
              ? "text-heading"
              : "text-subheading hover:text-heading",
          )}
        >
          {t.label}
        </button>
      ))}
      {right && <div className="ml-auto min-w-0">{right}</div>}
    </div>
  );
}
