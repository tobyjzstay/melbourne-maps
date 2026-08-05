import React from "react";

export function Section({ children, className }: { children: React.ReactNode; className?: string }) {
  return <div className={"flex flex-col gap-1" + (className ? ` ${className}` : "")}>{children}</div>;
}
