import React from "react";
import { cn } from "../lib/cn";

export function Panel({
  className = "",
  children,
  ...props
}: {
  className?: string;
  children: React.ReactNode;
} & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        // select-none: the panel chrome (rows, headers, tabs) is native-app UI, not selectable text —
        // so a click-drag or Ctrl+A doesn't highlight stop/service/route rows. Cascades to all children.
        "absolute z-10 select-none rounded-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
