import { LucideIcon } from "lucide-react";
import React from "react";
import { Icon } from "./Icon";

export function Chip({
  children,
  icon,
  title,
}: {
  children: React.ReactNode;
  icon: LucideIcon;
  title?: string;
}) {
  return (
    <div className="flex min-w-0 max-w-full items-center gap-1" title={title}>
      <Icon icon={icon} />
      <span className="truncate">{children}</span>
    </div>
  );
}
