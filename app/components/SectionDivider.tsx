import React from "react";

// Draggable horizontal divider between two stacked info-panel sections. The <ol>-bleed convention
// (-mx-2) elsewhere means the sections span full width; this handle matches with a full-width grab
// line and a generous pointer target, and delegates the actual resize to the parent's pointer handler.
export function SectionDivider({
  onPointerDown,
}: {
  onPointerDown: (e: React.PointerEvent) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      onPointerDown={onPointerDown}
      className="group -my-1 flex shrink-0 cursor-row-resize touch-none items-center py-1.5"
    >
      <div className="h-0.5 w-full rounded-full bg-ptv-light-warm-grey transition-colors group-hover:bg-hover" />
    </div>
  );
}
