import { LucideIcon } from "lucide-react";
import { cn } from "../lib/cn";

export function Icon({
  icon: Glyph,
  label,
  className,
  control = false,
}: {
  icon: LucideIcon;
  label?: string;
  className?: string;
  // Size the glyph like an icon button — 24px for a finger, 16px for a mouse — for an interactive indicator that
  // sits outside an IconButton (e.g. the chevron on a clickable expand/collapse row). Off by default: a
  // decorative glyph stays a fixed 16px everywhere.
  control?: boolean;
}) {
  // IconButton sizes its own glyph the same way (its [&_svg]:size-6 compact:[&_svg]:size-4), so a `control` icon
  // and a real icon button stay consistent, while decorative icons never grow.
  const glyph = (
    <Glyph
      className={cn(control ? "size-6 compact:size-4" : "size-4", "shrink-0", className)}
    />
  );

  return label ? (
    <span title={label} className="shrink-0">
      {glyph}
    </span>
  ) : (
    glyph
  );
}
