import React from "react";
import { cn } from "../lib/cn";

export const PANEL_MAX_HEIGHT = "max-h-[calc(100dvh-2*var(--panel-gap))]";
export const PANEL_SURFACE =
  "select-none rounded-xl bg-ptv-black-10/80 text-text shadow-2xl backdrop-blur";

export function Panel({
  children,
  className = "",
  flow = false,
  ...props
}: {
  children: React.ReactNode;
  className?: string;
  flow?: boolean;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        flow ? "" : "absolute z-1",
        PANEL_MAX_HEIGHT,
        PANEL_SURFACE,
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
