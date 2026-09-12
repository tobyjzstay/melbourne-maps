import { ReactNode } from "react";
import { cn } from "../lib/cn";
import { useIsOverflowing } from "./util";

export function Marquee({
  auto = false,
  children,
  className,
}: {
  auto?: boolean;
  children: ReactNode;
  className?: string;
}) {
  const { animationKey, overflowing, ref } = useIsOverflowing<HTMLSpanElement>([
    children,
  ]);

  return (
    <span
      className={cn(
        "relative truncate",
        !auto && "group-hover:text-clip",
        className,
      )}
      ref={ref}
    >
      <span
        className={cn(
          "marquee",
          overflowing && (auto ? "animate-auto" : "animate"),
        )}
        key={animationKey}
      >
        {children}
      </span>
    </span>
  );
}
