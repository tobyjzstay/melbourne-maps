import React from "react";
import { cn } from "../lib/cn";

export function Summary({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex shrink-0 select-text gap-2 px-4 py-2", className)}>
      {children}
    </div>
  );
}
