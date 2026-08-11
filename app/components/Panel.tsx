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
        "absolute z-10 rounded-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}
