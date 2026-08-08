import { Accessibility } from "lucide-react";

// The wheelchair-accessibility marker shared by the departures board (a stop showing each
// vehicle's accessibility) and the stop timeline (a vehicle showing each stop's). Rendered
// only when accessible — an absent icon means "not accessible or unknown" — and sized/placed
// identically in both so the two stay consistent. Callers gate it with `accessible &&`.
export function AccessibleIcon() {
  return (
    <span title="Accessible" className="shrink-0 text-ptv-light-warm-grey">
      <Accessibility className="size-4" />
    </span>
  );
}
