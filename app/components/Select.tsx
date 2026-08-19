import React from "react";

export type SelectOption = { value: string; label: string };

// A thin styling wrapper over a native <select>: shared type-ahead / accessibility / dropdown behaviour,
// consistent base text sizing, and an options array instead of hand-written <option>s. Layout/skin (bg,
// padding, borders) comes from `className`. Used by the rail OSM selector and the search category dropdown.
export function Select({
  value,
  onChange,
  options,
  className = "",
  ...props
}: {
  value: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  className?: string;
} & Omit<
  React.SelectHTMLAttributes<HTMLSelectElement>,
  "value" | "onChange" | "children"
>) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={`cursor-pointer text-sm outline-none md:text-xs ${className}`}
      {...props}
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
