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
        // min-h-7 gives a 28px touch target on mobile (centred via inline-flex); md+ reverts to compact.
        "inline-flex min-h-7 select-none items-center justify-center rounded-md px-2 py-1 text-sm font-medium md:min-h-0 md:text-xs",
        active ? "bg-cyan-500 text-zinc-900" : "bg-white/10 hover:bg-white/20",
        className,
      )}
    >
      {children}
    </button>
  );
}
