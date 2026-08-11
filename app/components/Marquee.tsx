import { ReactNode } from "react";
import { cn } from "../lib/cn";
import { useIsOverflowing } from "./util";

export function Marquee({
  children,
  className,
  auto = false,
}: {
  children: ReactNode;
  className?: string;
  auto?: boolean;
}) {
  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([
    children,
  ]);

  return (
    <span
      ref={ref}
      className={cn(
        "relative truncate",
        !auto && "group-hover:text-clip",
        className,
      )}
    >
      <span
        key={animationKey}
        className={cn(
          "marquee",
          overflowing && (auto ? "animate-auto" : "animate"),
        )}
      >
        {children}
      </span>
    </span>
  );
}
