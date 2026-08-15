import React from "react";
import { cn } from "../lib/cn";

// The panel's top summary block — the header styling shared by the filters header, a mode page, and the
// information panels: a bottom hairline (border-b) + consistent padding, so every panel's top part reads
// the same. Flex direction is left to the caller (add `flex-col` for stacked rows, or leave it a single
// row) because cn() is a plain join and won't resolve a flex-row/flex-col conflict.
export function Summary({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex shrink-0 gap-2 border-b border-white/10 px-4 py-3",
        className,
      )}
    >
      {children}
    </div>
  );
}
