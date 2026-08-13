import { Feed } from "@/types/feed";
import { COLORS, MAP } from "./constants";
import { MODES } from "./lib/modes";

const { alert, black, white } = COLORS;
const { fill, ring } = MAP.stroke.stop;
const DIAMETER = fill + 2 * ring;
const RADIUS = DIAMETER / 2;
const INNER_RADIUS = RADIUS - ring / 2;

export function StopIcon({
  className,
  feed,
  railReplacement,
}: {
  className?: string;
  feed?: Feed;
  railReplacement?: boolean;
}) {
  const { color } = MODES.find((m) => m.feed === feed) ?? {};
  const stroke = railReplacement ? alert.disruption : (color ?? black);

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
