import React from "react";
import { cn } from "../lib/cn";

export function Badge({
  children,
  className,
  title,
  variant = "default",
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
  variant?: "default" | "alert";
}) {
  return (
    <span
      aria-label={title}
      className={cn(
        "inline-flex items-center justify-center shrink-0 min-w-5 min-h-5 compact:min-w-4 compact:min-h-4 rounded text-xs compact:text-[10px] font-medium leading-normal tabular-nums tracking-tighter indent-[-0.05em]",
        variant === "alert"
          ? "bg-unscheduled font-semibold text-white"
          : "bg-hover",
        className,
      )}
      title={title}
    >
      {children}
    </span>
  );
}
