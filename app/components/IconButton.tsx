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
  active?: boolean;
  children: React.ReactNode;
  className?: string;
  disabled?: boolean;
  label: string;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className={cn(
        // select-none: never let the button (or its label, when disabled) be text-selected/highlighted.
        // Icon sizing is driven from here so call sites stay size-agnostic: mobile gets a bigger 32px touch
        // target (24px glyph + p-1), reverting to the compact 24px/16px on md+ (tablet + desktop, mouse).
        "inline-flex shrink-0 select-none items-center justify-center rounded p-1 transition hover:bg-hover disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent [&_svg]:size-6 compact:[&_svg]:size-4",
        active === false && "opacity-50",
        className,
      )}
      disabled={disabled}
      onClick={onClick}
      title={label}
      type="button"
    >
      {children}
    </button>
  );
}
