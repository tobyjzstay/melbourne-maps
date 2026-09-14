import { Feed } from "@/types/feed";
import { Stop } from "@/types/gtfs";
import { COLORS, MAP } from "../constants";
import { MODES } from "../lib/modes";
import { isRailReplacementStop } from "../lib/stop-name";

const { alert, white, unknown } = COLORS;
// Either entry would do: the two differ in absolute px but not in shape (ring is 1/3 of the fill at
// both), and this is a viewBox — the rendered size comes from the caller's className.
const { fill, ring } = MAP.stroke.stop.compact;
const DIAMETER = fill + 2 * ring;
const RADIUS = DIAMETER / 2;
const INNER_RADIUS = RADIUS - ring / 2;

export function StopIcon({
  stop,
  feed,
  className,
}: {
  className?: string;
  feed?: Feed;
  stop?: Stop;
}) {
  const { modes } = stop ?? {};

  const mode = MODES.find((mode) =>
    feed ? mode.feed === feed : modes?.includes(mode.feed),
  );
  const stroke =
    stop && isRailReplacementStop(stop)
      ? alert.disruption
      : (mode?.color ?? unknown.color);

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
