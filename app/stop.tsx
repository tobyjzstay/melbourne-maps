type StopSize = "sm" | "md" | "lg";

const DEFAULT_SIZE: StopSize = "md";
const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.4,
} as const;
const STOP = {
  diameter: 1.2, // em
  border: 0.25, // em
  fontSize: 12, // px
} as const;

export function Stop({ color, label, size = DEFAULT_SIZE }: { color: string; label?: string; size?: StopSize }) {
  const scale = SIZES[size];

  return (
    <div
      className="relative translate-y-1/2 rounded-full bg-white"
      style={{
        width: `${STOP.diameter * scale}em`,
        height: `${STOP.diameter * scale}em`,
        border: `${STOP.border * scale}em solid ${color}`,
      }}
    >
      {label && (
        <span
          aria-hidden
          className="absolute left-full top-1/2 whitespace-nowrap -translate-y-1/2 text-ptv-network-grey font-semibold [font-family:var(--font-network-sans)]"
          style={{
            fontFamily: "var(--font-network-sans)",
            fontSize: STOP.fontSize * scale,
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
