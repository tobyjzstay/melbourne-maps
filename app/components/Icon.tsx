import { LucideIcon } from "lucide-react";
import { cn } from "../lib/cn";

export function Icon({
  className,
  icon: Glyph,
  label,
}: {
  className?: string;
  icon: LucideIcon;
  label?: string;
}) {
  const glyph = (
    <Glyph className={cn("size-5 compact:size-4", "shrink-0", className)} />
  );

  return label ? (
    <span className="shrink-0" title={label}>
      {glyph}
    </span>
  ) : (
    glyph
  );
}
