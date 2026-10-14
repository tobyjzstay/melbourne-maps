import { Feed } from "@/types/feed";
import { COLORS, MAP } from "../constants";
import { MODE_COLORS } from "../lib/modes";

const { unknown, white } = COLORS;
const { fill, ring } = MAP.stroke.stop.compact;
const DIAMETER = fill + 2 * ring;
const RADIUS = DIAMETER / 2;
const INNER_RADIUS = RADIUS - ring / 2;

export function StopIcon({
  className,
  feed,
}: {
  className?: string;
  feed?: Feed;
}) {
  const stroke = (feed && MODE_COLORS.get(feed)) || unknown.color;

  return (
    <svg
      className={className}
      height="100%"
      preserveAspectRatio="xMidYMid meet"
      style={{ display: "block" }}
      viewBox={`0 0 ${DIAMETER} ${DIAMETER}`}
      width="100%"
    >
      <circle
        cx={RADIUS}
        cy={RADIUS}
        fill={white}
        r={INNER_RADIUS}
        stroke={stroke}
        strokeWidth={ring}
      />
    </svg>
  );
}
