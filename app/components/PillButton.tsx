import React from "react";
import { cn } from "../lib/cn";

// Small pill button used for toggles ("Show all", "Plan trip", "Track layout").
// `active` gives the highlighted cyan state.
export function PillButton({
  active = false,
  onClick,
  children,
  className = "",
}: {
  active?: boolean;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        "select-none rounded-md px-2 py-1 text-xs font-medium",
        active ? "bg-cyan-500 text-zinc-900" : "bg-white/10 hover:bg-white/20",
        className,
      )}
    >
      {children}
    </button>
  );
}
