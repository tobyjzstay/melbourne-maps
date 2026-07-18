import React from "react";

// The shared frosted-glass floating panel used by the filter, info, navigation
// and track-layout overlays. Pass placement/size/layout via className.
const GLASS = "rounded-xl bg-zinc-900/90 text-zinc-100 shadow-2xl ring-1 ring-white/10 backdrop-blur";

export function Panel({
  className = "",
  children,
  ...props
}: { className?: string; children: React.ReactNode } & React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`absolute z-10 ${GLASS} ${className}`} {...props}>
      {children}
    </div>
  );
}
