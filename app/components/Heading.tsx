import React from "react";

export function Heading({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex text-xs font-medium uppercase tracking-wide text-text${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}
