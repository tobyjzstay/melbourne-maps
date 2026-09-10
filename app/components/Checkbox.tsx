import React from "react";
import { cn } from "../lib/cn";

// Native checkbox sized for touch — 24px on mobile, the compact 16px on md+ (tablet/desktop). Encapsulates
// the two things every call site was repeating: writing `indeterminate` (it has no HTML attribute, only a
// DOM property, so it needs a ref) and stopping the click from bubbling to a clickable row/header wrapper.
export function Checkbox({
  checked,
  indeterminate = false,
  onChange,
  label,
  className,
  disabled = false,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  label?: string;
  className?: string;
  disabled?: boolean;
}) {
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      checked={checked}
      onChange={onChange}
      disabled={disabled}
      // The checkbox sits inside a clickable row/mode header — its own click must not toggle that too.
      onClick={(e) => e.stopPropagation()}
      aria-label={label}
      className={cn(
        "size-5 shrink-0 accent-accent compact:size-4",
        disabled && "cursor-not-allowed opacity-40",
        className,
      )}
    />
  );
}
