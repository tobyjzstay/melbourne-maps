import { ChevronDown } from "lucide-react";
import { cn } from "../lib/cn";
import {
  DropdownField,
  DropdownOption,
  DropdownPanel,
  useDropdown,
} from "./dropdown";

export type SelectOption = { label: string; value: string };

export function Select({
  className = "",
  disabled = false,
  label,
  onChange,
  options,
  value,
}: {
  className?: string;
  disabled?: boolean;
  label: string;
  onChange: (value: string) => void;
  options: SelectOption[];
  value: string;
}) {
  const { fieldRef, open, panelRef, rect, rootRef, setOpen } = useDropdown();
  const current = options.find((o) => o.value === value);

  return (
    <div className={cn("relative", className)} ref={rootRef}>
      <DropdownField
        chevron={ChevronDown}
        disabled={disabled}
        expanded={open}
        fieldRef={fieldRef}
        label={label}
        onClick={() => setOpen((o) => !o)}
        sizers={options.map((option) => option.label)}
        summary={current?.label ?? value}
      />
      {open && rect && (
        <DropdownPanel panelRef={panelRef} rect={rect}>
          <ul>
            {options.map((option) => (
              <DropdownOption
                key={option.value}
                label={option.label}
                onClick={() => {
                  onChange(option.value);
                  setOpen(false);
                }}
                selected={option.value === value}
              />
            ))}
          </ul>
        </DropdownPanel>
      )}
    </div>
  );
}
