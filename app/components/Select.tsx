import { LucideIcon } from "lucide-react";
import React from "react";
import { cn } from "../lib/cn";
import { Icon } from "./Icon";

export type SelectOption = { label: string; value: string };

export function Select({
  className = "",
  icon,
  iconClassName = "",
  onChange,
  options,
  value,
  ...props
}: {
  className?: string;
  icon?: LucideIcon;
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
