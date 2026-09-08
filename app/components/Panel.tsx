import React from "react";
import { cn } from "../lib/cn";

// dvh rather than vh: on mobile `100vh` is the height the page would have with the browser's address bar
// hidden, so a cap derived from it lets a panel grow taller than the visible area. `100dvh` is the area
// actually on screen. Matches the app container in maps.tsx, which is h-dvh for the same reason.
const MAX_HEIGHT = "max-h-[calc(100dvh-2*var(--panel-gap))]";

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
