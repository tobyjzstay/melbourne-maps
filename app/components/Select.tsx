import { LucideIcon } from "lucide-react";
import React from "react";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

export type SelectOption = { label: string; value: string };

// A native <select> dressed as one of the app's grey rounded "fields", with an optional leading icon
// adornment. The icon is absolutely positioned so the <select> can span the FULL field width — that way the
// browser's options popup (whose width tracks the select's box) is as wide as the whole field, icon
// included, instead of starting after a sibling icon. Field height comes from the caller's `className`
// (min-h-*, base is min-h-8 for mobile); bg-transparent on the select lets the wrapper's grey/rounding show
// through. Used by the rail OSM selector and the search category dropdown.
export function Select({
  value,
  onChange,
  options,
  icon,
  iconClassName = "",
  className = "",
  ...props
}: {
  className?: string;
  // Optional leading glyph, e.g. the rail-network or search-category icon.
  icon?: LucideIcon;
  // Extra classes for the icon (e.g. the rail selector dims it when nothing is selected). Opacity lives
  // here, not in a base class, so callers can override it without losing to same-property CSS ordering.
  iconClassName?: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  value: string;
} & Omit<
  React.SelectHTMLAttributes<HTMLSelectElement>,
  "value" | "onChange" | "children"
>) {
  return (
    <div
      className={cn(
        "relative flex min-h-8 items-center rounded bg-ptv-black-20",
        className,
      )}
    >
      {icon && (
        <span className="pointer-events-none absolute inset-y-0 left-2 flex items-center">
          <Icon className={iconClassName} icon={icon} />
        </span>
      )}
      <select
        className={cn(
          "min-w-0 w-full cursor-pointer self-stretch bg-transparent text-sm outline-none compact:text-xs",
          icon ? "pl-8 pr-2" : "px-2",
        )}
        onChange={(e) => onChange(e.target.value)}
        // w-full + self-stretch so the select fills the field (full width → full-width popup; full height →
        // full click target). pl-8 clears the overlaid icon; without one, normal px-2.
        value={value}
        {...props}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}
