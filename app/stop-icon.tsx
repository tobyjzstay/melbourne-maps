import { Feed } from "@/types/feed";
import { COLORS, MAP } from "./constants";
import { MODES } from "./lib/modes";

// Hollow stop marker (PTV MSG p.167), matching the map's stop circles: a white fill ringed by the
// mode colour, the ring 1/3 of the fill wide — so the total diameter is 5/3 (1⅔) of the fill "x".
// Drawn in a square viewBox at those exact ratios and scaled with preserveAspectRatio "meet", so it
// centres and grows to min(width, height) of whatever box the caller gives it.
const DIAMETER = MAP.stroke.stop.fill + 2 * MAP.stroke.stop.ring; // fill + one ring each side
const RING = MAP.stroke.stop.ring;
// SVG strokes straddle the path, so pull the radius in by half the ring — its outer edge then lands
// exactly on the diameter and the white fill inside it reads as the hollow centre.
const RADIUS = DIAMETER / 2 - RING / 2;

export function StopIcon({
  feed,
  rr,
  className,
}: {
  feed?: Feed;
  rr?: boolean;
  className?: string;
}) {
  const { color: _color } = MODES.find((m) => m.feed === feed) || {};
  // Rail-replacement bus stops take the disruption colour (matching their route lines), not the metro
  // blue their mode would otherwise give — same override the map applies (see STROKE_COLOR_EXPR).
  const color = rr ? COLORS.alert.disruption : (_color ?? COLORS.black);

  return (
    <svg
      viewBox={`0 0 ${DIAMETER} ${DIAMETER}`}
      preserveAspectRatio="xMidYMid meet"
      width="100%"
      height="100%"
      className={className}
      style={{ display: "block" }}
    >
      <circle
        cx={DIAMETER / 2}
        cy={DIAMETER / 2}
        r={RADIUS}
        fill={COLORS.white}
        stroke={color}
        strokeWidth={RING}
      />
    </svg>
  );
}
