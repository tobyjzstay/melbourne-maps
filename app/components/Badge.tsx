import React from "react";
import { cn } from "../lib/cn";

// A small pill badge — the container behind the platform badges (StopTimeline / DeparturesBoard). The
// `alert` variant highlights it (e.g. a service moved to a different platform). `title` labels it for
// both the tooltip and screen readers, since the visible text is usually just a code/number.
export function Badge({
  children,
  variant = "default",
  title,
  className,
}: {
  children: React.ReactNode;
  variant?: "default" | "alert";
  title?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        // `tracking-tighter` adds trailing letter-spacing after the last glyph too, which shifts
        // flex-centered TEXT off-centre by half the tracking; a matching text-indent balances the leading
        // and trailing space so it re-centres (inherited to the text; harmless for an icon child).
        "inline-flex items-center justify-center shrink-0 min-w-4 min-h-4 rounded text-[10px] font-medium leading-normal tabular-nums tracking-tighter indent-[-0.05em]",
        variant === "alert"
          ? "bg-unscheduled font-semibold text-white"
          : "bg-hover",
        className,
      )}
      title={title}
      aria-label={title}
    >
      {children}
    </span>
  );
}
