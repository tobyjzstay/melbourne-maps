import React from "react";
import { cn } from "../lib/cn";

export function Heading({
  children,
  className = "",
}: {
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex text-sm font-medium uppercase tracking-wide md:text-xs",
        className,
      )}
    >
      {children}
    </div>
  );
}
