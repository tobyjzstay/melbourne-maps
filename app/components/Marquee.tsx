import { ReactNode } from "react";
import { useIsOverflowing } from "./util";

// Single-line label that truncates with an ellipsis at rest and scrolls (marquee) when it
// overflows. By default it scrolls on hover of an ancestor `.group` (route/variant/list rows);
// pass `auto` to scroll whenever it overflows without hover (e.g. the info-panel header). Layout
// (min-w-0/flex-1/w-full/…) and text styling are supplied via className so it drops into any
// container. Content changes re-measure and restart the scroll from the start.
export function Marquee({
  children,
  className,
  auto = false,
}: {
  children: ReactNode;
  className?: string;
  auto?: boolean;
}) {
  const { ref, overflowing, animationKey } = useIsOverflowing<HTMLSpanElement>([children]);
  return (
    <span
      ref={ref}
      className={`relative overflow-hidden whitespace-nowrap text-ellipsis${auto ? "" : " group-hover:text-clip"}${
        className ? ` ${className}` : ""
      }`}
    >
      <span key={animationKey} className={`marquee${overflowing ? (auto ? " animate-auto" : " animate") : ""}`}>
        {children}
      </span>
    </span>
  );
}
