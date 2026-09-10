import { Loader2 } from "lucide-react";
import React from "react";
import { cn } from "../lib/cn";

export function Heading({
  children,
  className = "",
  loading = false,
}: {
  children: React.ReactNode;
  className?: string;
  // Any of the section's content is still arriving. Shows a spinner pinned to the heading's right edge —
  // the section keeps its own layout and just signals that what's below it isn't final yet. This replaces
  // the spinner the removed SourceBadge used to carry in its status-dot slot, and generalises it: it's
  // driven by the section's own loading flag rather than by whether a live estimate happened to arrive.
  loading?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center text-sm font-medium uppercase tracking-wide compact:text-xs",
        className,
      )}
    >
      {children}
      {loading && (
        // ml-auto pins it right whatever the heading holds; shrink-0 so a long heading can't squash it.
        // aria-hidden — the spinner is decoration, and the row it belongs to already conveys its state.
        <Loader2
          aria-hidden
          className="ml-auto size-3 shrink-0 animate-spin text-subheading"
        />
      )}
    </div>
  );
}
