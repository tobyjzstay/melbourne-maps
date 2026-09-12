import { cn } from "../lib/cn";

export function Divider({
  className = "",
  orientation = "horizontal",
}: {
  className?: string;
  orientation?: "horizontal" | "vertical";
}) {
  return (
    <div
      className={cn(
        "shrink-0 rounded-full bg-ptv-black-20",
        orientation === "vertical" ? "w-0.5 self-stretch" : "h-0.5 w-full",
        className,
      )}
    />
  );
}
