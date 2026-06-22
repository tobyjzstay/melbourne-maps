import React from "react";

// Subtle icon-only button (e.g. the ✕ close on the info panel).
export function IconButton({
  onClick,
  label,
  children,
  className = "",
}: {
  onClick: () => void;
  label: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      className={`rounded-md px-2 py-1 text-xs text-zinc-400 hover:bg-white/10 hover:text-zinc-100 ${className}`}
    >
      {children}
    </button>
  );
}
