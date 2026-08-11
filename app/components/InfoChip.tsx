import { LucideIcon } from "lucide-react";
import React from "react";
import { Icon } from "./Icon";

export function InfoChip({
  icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-1" title={title}>
      <Icon icon={icon} />
      {children}
    </div>
  );
}
