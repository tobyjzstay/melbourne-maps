import React from "react";
import { cn } from "../lib/cn";

const MAX_HEIGHT = "max-h-[calc(100vh-2*var(--panel-gap))]";

export function Panel({
  children,
  className = "",
  flow = false,
  ...props
}: {
  className?: string;
  flow?: boolean;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        flow ? "" : "absolute z-10",
        MAX_HEIGHT,
        "select-none rounded-xl bg-ptv-black-10/80 text-text shadow-2xl backdrop-blur",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
