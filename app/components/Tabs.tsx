import { Loader2 } from "lucide-react";
import { cn } from "../lib/cn";

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  loading = false,
}: {
  loading?: boolean;
  onChange: (key: T) => void;
  tabs: { key: T; label: string }[];
  value: T;
}) {
  return (
    <div className="flex shrink-0 items-center gap-3 text-sm font-medium uppercase tracking-wide compact:text-xs">
      <div className="scrollbar-none flex min-w-0 items-center gap-3 overflow-x-auto">
        {tabs.map((tab) => (
          <button
            className={cn(
              "shrink-0 cursor-pointer whitespace-nowrap uppercase transition-colors",
              value === tab.key
                ? "text-heading"
                : "text-subheading hover:text-heading",
            )}
            key={tab.key}
            onClick={() => onChange(tab.key)}
            type="button"
          >
            {tab.label}
          </button>
        ))}
      </div>
      {loading && (
        <Loader2
          aria-hidden
          className="ml-auto size-3 shrink-0 animate-spin text-subheading"
        />
      )}
    </div>
  );
}
