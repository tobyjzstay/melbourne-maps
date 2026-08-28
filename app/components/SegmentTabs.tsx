import {
  ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../lib/cn";
import { SheetContext } from "../SheetContext";

// A row of clickable section labels styled exactly like the desktop section Headings (text-xs, medium,
// uppercase, tracked) — used on the merged layouts to switch between stacked sections instead of the
// draggable split. The active label reads like a heading (heading colour); the others are dimmed
// (subheading). `right` holds optional trailing content (e.g. the active section's source badge), which
// inherits this row's uppercase/xs styling just as it does inside a desktop Heading.
//
// When the tabs + `right` don't fit on one line, the row splits in two: the tabs stay on top (scrolling
// horizontally if there are too many to fit) and `right` drops to its own line below, aligned right —
// instead of `right` wrapping mid-word. Measured against the tabs' and `right`'s natural widths, so it
// only stacks when it genuinely has to and unstacks the moment there's room again.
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
  const containerRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLSpanElement>(null);
  const [stacked, setStacked] = useState(false);
  const hasRight = right != null;

  // The gap (px) that sits between the tabs and `right` on a single line (gap-3). Added to the fit test.
  const ROW_GAP = 12;
  useLayoutEffect(() => {
    const container = containerRef.current;
    const tabsEl = tabsRef.current;
    if (!container || !tabsEl) return;
    const measure = () => {
      // scrollWidth/offsetWidth are the elements' NATURAL content widths regardless of the current mode
      // (the tabs' overflow-x-auto and `right`'s alignment don't change them), so the test is stable and
      // doesn't oscillate between stacked and not.
      const rightW = rightRef.current?.offsetWidth ?? 0;
      const needed = tabsEl.scrollWidth + (rightW ? ROW_GAP + rightW : 0);
      setStacked(needed > container.clientWidth + 1);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    ro.observe(tabsEl);
    if (rightRef.current) ro.observe(rightRef.current);
    return () => ro.disconnect();
  }, [tabs.length, hasRight]);

  // Stacking makes this row a line taller, pushing the list below down. In the mobile sheet the body box is
  // pinned to the snap height, so that growth doesn't fire the sheet's ResizeObserver — nudge it to
  // re-measure (its mid snap bases off the list's top, so it grows with us). Skip the mount run: a fresh,
  // non-stacked selection shouldn't have its rise animation interrupted; only a genuine stack change nudges.
  const { remeasure } = useContext(SheetContext);
  const stackedMounted = useRef(false);
  useEffect(() => {
    if (!stackedMounted.current) {
      stackedMounted.current = true;
      return;
    }
    remeasure();
  }, [stacked, remeasure]);

  return (
    <div
      ref={containerRef}
      className={cn(
        "flex shrink-0 text-sm font-medium uppercase tracking-wide md:text-xs",
        stacked ? "flex-col gap-1" : "items-center gap-3",
      )}
    >
      <div
        ref={tabsRef}
        className={cn(
          // w-fit max-w-full: keep this content-sized so `scrollWidth` is the tabs' NATURAL width in both
          // modes. Without w-fit, when stacked it stretches to the full column width and `scrollWidth`
          // reads that width (tabs fit inside), so the fit test always fails and it never un-stacks.
          "flex w-fit max-w-full items-center gap-3",
          // Row 1 when stacked: let the tabs scroll horizontally rather than shrink/wrap.
          stacked && "overflow-x-auto",
        )}
      >
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => onChange(t.key)}
            // uppercase on the button itself: form controls reset text-transform, so they don't inherit
            // the row's uppercase the way the badge span does. shrink-0/nowrap so labels stay whole and
            // scroll (row 1) instead of compressing.
            className={cn(
              "shrink-0 whitespace-nowrap uppercase transition-colors",
              value === t.key
                ? "text-heading"
                : "text-subheading hover:text-heading",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      {right && (
        <span
          ref={rightRef}
          className={cn(
            // shrink-0 so its measured width is the NATURAL width — not a flex-shrunk one, which would
            // under-read on mount and wrongly stay single-line until a resize forced a re-measure.
            "shrink-0 whitespace-nowrap",
            // Single line: push to the right. Stacked: its own line below, aligned right.
            stacked ? "self-end" : "ml-auto",
          )}
        >
          {right}
        </span>
      )}
    </div>
  );
}
