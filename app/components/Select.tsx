import { ChevronDown } from "lucide-react";
import React from "react";
import { cn } from "../lib/cn";
import {
  DropdownField,
  DropdownOption,
  DropdownPanel,
  useDropdown,
} from "./dropdown";

export type SelectOption = { label: string; value: string };

/** A dropdown that picks ONE value.
 *
 *  It was a native `<select>`, which looked right on its own but not beside the multi-select added next
 *  to it — and that one cannot be native (see ./dropdown). Both are built from the same field and panel
 *  now, so they differ only in what a row does: this one picks and closes, the other checks and stays. */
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
  /** Accessible name for the control (the field is a button, not a native select). */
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
        // Wide enough for any of them, so picking a longer value doesn't shove the row beside it.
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
