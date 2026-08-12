import React from "react";
import { cn } from "../lib/cn";

export function Section({
  children,
  className,
  ref,
  style,
}: {
  children: React.ReactNode;
  className?: string;
  ref?: React.Ref<HTMLDivElement>;
  style?: React.CSSProperties;
}) {
  return (
    <div
      ref={ref}
      className={cn("flex flex-col gap-1", className)}
      style={style}
    >
      {children}
    </div>
  );
}
