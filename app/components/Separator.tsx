import React from "react";
import { Divider } from "./Divider";

export function Separator({
  onPointerDown,
}: {
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      aria-orientation="horizontal"
      className="group -my-1 flex shrink-0 cursor-row-resize touch-none items-center py-1.5"
      onPointerDown={onPointerDown}
      role="separator"
    >
      <Divider className="transition-colors group-hover:bg-hover" />
    </div>
  );
}
