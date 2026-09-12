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
        <Loader2
          aria-hidden
          className="ml-auto size-3 shrink-0 animate-spin text-subheading"
        />
      )}
    </div>
  );
}
