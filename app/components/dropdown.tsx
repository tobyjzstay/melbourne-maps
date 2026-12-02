import { Check, LucideIcon, X } from "lucide-react";
import React from "react";
import { createPortal } from "react-dom";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

/** The mechanics both dropdowns share: Select (one value) and MultiSelect (several). Custom because there
 *  is no native multi-select dropdown (`<select multiple>` is an always-open list box), and the single one
 *  follows so the two read as one control.
 *
 *  The panel is portalled to the body and positioned from the field's rect: as a child of the field it sat
 *  inside the filter row's `overflow-hidden` collapse wrapper and was clipped to a sliver. */
export function useDropdown() {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const fieldRef = React.useRef<HTMLButtonElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  const [rect, setRect] = React.useState<DOMRect | null>(null);

  // Follow the field while open: the sheet it lives in can scroll or resize under it.
  React.useEffect(() => {
    if (!open) return;
    const place = () =>
      setRect(fieldRef.current?.getBoundingClientRect() ?? null);
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  // Close on an outside click or Escape: a popover, not a dialog, so no focus trap.
  React.useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      // The panel is portalled, so it isn't a descendant of the field and must be counted explicitly.
      if (
        !rootRef.current?.contains(target) &&
        !panelRef.current?.contains(target)
      )
        setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return { fieldRef, open, panelRef, rect, rootRef, setOpen };
}

/** The closed field: the text inputs' grey box, the current value and a chevron. Both dropdowns render it. */
export function DropdownField({
  chevron,
  clearLabel,
  disabled = false,
  expanded,
  label,
  onClear,
  onClick,
  fieldRef,
  sizers,
  summary,
}: {
  chevron: LucideIcon;
  clearLabel?: string;
  disabled?: boolean;
  expanded: boolean;
  fieldRef: React.RefObject<HTMLButtonElement | null>;
  label: string;
  /** Renders a clear X at the end of the field, as the search input has. */
  onClear?: () => void;
  onClick: () => void;
  /** Every value the field may show, so it can be sized to the widest up front. */
  sizers?: string[];
  summary: string;
}) {
  return (
    <div className="relative flex items-center">
      <button
        aria-expanded={expanded}
        aria-haspopup="listbox"
        aria-label={label}
        className={cn(
          "flex min-h-8 w-full items-center gap-1 rounded bg-ptv-black-20 px-2 text-sm compact:min-h-7 compact:text-xs",
          disabled ? "cursor-not-allowed opacity-50" : "cursor-pointer",
        )}
        disabled={disabled}
        onClick={onClick}
        ref={fieldRef}
        type="button"
      >
        {/* `sizers` stacks every value the field can hold in one grid cell, all but the current one
            invisible, so the field is as wide as the widest and never resizes or truncates as the value
            changes. Measuring in JS would land a frame and a re-render later. */}
        <span
          className={cn("grid min-w-0 flex-1 text-left", onClear && "mr-5")}
        >
          {sizers?.map((text) => (
            <span
              aria-hidden
              className="invisible col-start-1 row-start-1 truncate"
              key={text}
            >
              {text}
            </span>
          ))}
          <span className="col-start-1 row-start-1 truncate">{summary}</span>
        </span>
        <Icon className="shrink-0 opacity-60" icon={chevron} />
      </button>
      {/* Positioned over the field's right edge rather than nested: the field is a button, and a button
          inside a button is invalid. */}
      {onClear && (
        <button
          aria-label={clearLabel}
          className="absolute right-7 opacity-60 hover:opacity-100"
          onClick={(event) => {
            event.stopPropagation();
            onClear();
          }}
          type="button"
        >
          <Icon icon={X} />
        </button>
      )}
    </div>
  );
}

/** The open panel, on the same surface as the panels it opens over (see Panel). Width follows the field
 *  unless a caller asks otherwise. */
export function DropdownPanel({
  children,
  className = "",
  panelRef,
  rect,
}: {
  children: React.ReactNode;
  className?: string;
  panelRef: React.RefObject<HTMLDivElement | null>;
  rect: DOMRect;
}) {
  return createPortal(
    <div
      className={cn(
        "fixed z-50 max-h-72 overflow-y-auto rounded bg-ptv-black-10 p-1 text-text shadow-2xl",
        className,
      )}
      ref={panelRef}
      role="listbox"
      style={{ left: rect.left, minWidth: rect.width, top: rect.bottom + 4 }}
    >
      {children}
    </div>,
    document.body,
  );
}

/** One option row. The check column is always laid out, so the labels line up. */
export function DropdownOption({
  count,
  indent = false,
  label,
  onClick,
  selected,
}: {
  /** A muted tally after the label, in the filter list's style. */
  count?: number;
  /** A family member, indented under its family row by one check column. */
  indent?: boolean;
  label: string;
  onClick: () => void;
  selected: boolean;
}) {
  return (
    <li>
      <button
        aria-selected={selected}
        className={cn(
          "flex w-full items-center gap-2 rounded py-1 pr-2 text-left text-sm hover:bg-hover compact:text-xs",
          indent ? "pl-6" : "pl-2",
        )}
        onClick={onClick}
        role="option"
        type="button"
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          {selected && <Icon icon={Check} />}
        </span>
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {/* Steps with the density like the rest of the row; a flat text-xs left it a size smaller than its
            label on touch. */}
        {count != null && (
          <span className="shrink-0 text-sm tabular-nums opacity-80 compact:text-xs">
            {count}
          </span>
        )}
      </button>
    </li>
  );
}
