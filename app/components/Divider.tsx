import React from "react";
import { cn } from "../lib/cn";

// A thin rounded rule in the ptv line colour. Horizontal (full-width) by default, or vertical for
// separating inline controls. The vertical variant uses `self-stretch` (not `h-full`) so it fills the row
// height in a flex parent even when that parent's height is auto — `h-full` (height:100%) would resolve to
// 0 there and collapse. So a vertical Divider must sit in a flex/grid row. Extra classes via `className`
// (e.g. a hover colour, or `h-4`/`my-1` to inset it). Purely visual; add a role at the call site if it's a
// semantic separator.
export function Divider({
  orientation = "horizontal",
  className = "",
}: {
  orientation?: "horizontal" | "vertical";
  className?: string;
}) {
  return (
    <div
      className={cn(
        "shrink-0 rounded-full bg-ptv-black-20",
        orientation === "vertical" ? "w-0.5 self-stretch" : "h-0.5 w-full",
        className,
      )}
    />
  );
}
