import React from "react";
import { cn } from "../lib/cn";

export function Panel({
  className = "",
  flow = false,
  children,
  ...props
}: {
  className?: string;
  // Drop the absolute positioning + z so the panel is a normal flow/flex item — used on desktop where the
  // left panel, the search and the right panel share one flex row (see ResponsivePanels). Default keeps
  // the standalone floating card (tablet side panel, and any other absolute placement).
  flow?: boolean;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        // select-none: the panel chrome (rows, headers, tabs) is native-app UI, not selectable text —
        // so a click-drag or Ctrl+A doesn't highlight stop/service/route rows. Cascades to all children.
        flow ? "" : "absolute z-10",
        "select-none rounded-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
