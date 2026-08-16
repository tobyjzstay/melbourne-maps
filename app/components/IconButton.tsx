import React from "react";
import { cn } from "../lib/cn";

export function IconButton({
  onClick,
  label,
  children,
  active,
  disabled,
  className = "",
}: {
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  label: string;
  children: React.ReactNode;
  active?: boolean;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={cn(
        // select-none: never let the button (or its label, when disabled) be text-selected/highlighted.
        "shrink-0 select-none rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent",
        active === false && "opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}
