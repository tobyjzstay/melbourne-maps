import { LucideIcon } from "lucide-react";
import { cn } from "../lib/cn";

export function Icon({
  icon: Glyph,
  label,
  className,
}: {
  icon: LucideIcon;
  label?: string;
  className?: string;
}) {
  const glyph = <Glyph className={cn("size-4 shrink-0", className)} />;

  return label ? (
    <span title={label} className="shrink-0">
      {glyph}
    </span>
  ) : (
    glyph
  );
}
