import { CalendarArrowUp } from "lucide-react";
import React from "react";
import { Icon } from "../components/Icon";
import { num } from "../lib/num";

// Live "Xm Ys" counter since the selected vehicle last reported its position.
export function LastUpdated({ timestamp }: { timestamp: unknown }) {
  const [now, setNow] = React.useState(Date.now);
  const tsNum = num(timestamp);
  React.useEffect(() => {
    if (timestamp == null || tsNum === 0) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [timestamp, tsNum]);
  if (timestamp == null || tsNum === 0) return null;
  const elapsed = Math.floor(now / 1000 - tsNum);
  if (elapsed <= 0) return null;
  return (
    <div className="flex items-center gap-1">
      <Icon icon={CalendarArrowUp} />
      {`${Math.floor(elapsed / 60)}m ${elapsed % 60}s`}
    </div>
  );
}
