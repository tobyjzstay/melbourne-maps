import React from "react";

export function Heading({ children }: { children: React.ReactNode }) {
  return <div className="flex text-xs font-medium uppercase tracking-wide text-text">{children}</div>;
}
