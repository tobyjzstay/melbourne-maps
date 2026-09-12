import React from "react";
import { cn } from "../lib/cn";

export function Checkbox({
  checked,
  className,
  disabled = false,
  indeterminate = false,
  label,
  onChange,
}: {
  checked: boolean;
  className?: string;
  disabled?: boolean;
  indeterminate?: boolean;
  label?: string;
  onChange: () => void;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      aria-label={label}
      checked={checked}
      className={cn(
        "size-6 shrink-0 accent-accent compact:size-4",
        disabled && "cursor-not-allowed opacity-40",
        className,
      )}
      disabled={disabled}
      onChange={onChange}
      onClick={(e) => e.stopPropagation()}
      ref={ref}
      type="checkbox"
    />
  );
}
