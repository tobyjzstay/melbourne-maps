type StopSize = "sm" | "md" | "lg";

const DEFAULT_SIZE: StopSize = "md";
const STOP = {
  diameter: 1.2, // em
  border: 0.25, // em
  fontSize: 12, // px
} as const;
const SIZES = {
  sm: 0.8,
  md: 1,
  lg: 1.4,
} as const;

export function Stop({ color, label, size = DEFAULT_SIZE }: { color: string; label?: string; size?: StopSize }) {
  const scale = SIZES[size];

  return (
    <div
      className="relative rounded-full -translate-y-1/2 bg-white"
      style={{
        width: `${STOP.diameter * scale}em`,
        height: `${STOP.diameter * scale}em`,
        border: `${STOP.border * scale}em solid ${color}`,
      }}
    >
      {label && (
        <span
          aria-hidden
          className="absolute left-full top-1/2 whitespace-nowrap"
          style={{
            transform: "translateY(-50%)",
            color: "#333434",
            fontFamily: "var(--font-network-sans)",
            fontSize: STOP.fontSize * scale,
            fontWeight: 400,
          }}
        >
          {label}
        </span>
      )}
    </div>
  );
}
