import { ChevronDown } from "lucide-react";
import React from "react";
import { cn } from "../lib/cn";
import {
  DropdownField,
  DropdownOption,
  DropdownPanel,
  useDropdown,
} from "./dropdown";

export type MultiSelectOption = {
  /** Shown muted after the label: how many of this class are running. */
  count?: number;
  label: string;
  value: string;
};

/** Several classes that are variants of one thing (A1/A2, XT1/XT2). Its row selects or clears the whole
 *  family, and reads as checked when every member is. */
export type MultiSelectFamily = { label: string; options: MultiSelectOption[] };

export type MultiSelectGroup = {
  /** Pictogram name for the group heading (public/pictograms/<image>.svg), where the group has one. */
  image?: string;
  label: string;
  /** A family of one isn't worth the nesting, so callers pass those as plain options. */
  options: (MultiSelectFamily | MultiSelectOption)[];
};

const isFamily = (
  option: MultiSelectFamily | MultiSelectOption,
): option is MultiSelectFamily => "options" in option;

/** A dropdown that picks several values. Nothing selected means no filter, not an empty one. */
export function MultiSelect({
  className = "",
  disabled = false,
  emptyLabel,
  groups,
  label,
  onChange,
  value,
}: {
  className?: string;
  disabled?: boolean;
  /** Shown when nothing is picked: "the filter is off", not "nothing matches". */
  emptyLabel: string;
  groups: MultiSelectGroup[];
  /** Accessible name (the field is a button, not a native select). */
  label: string;
  onChange: (value: Set<string>) => void;
  value: Set<string>;
}) {
  const { fieldRef, open, panelRef, rect, rootRef, setOpen } = useDropdown();

  // The names in panel order rather than click order, so one selection always reads the same way.
  const summary =
    value.size === 0
      ? emptyLabel
      : groups
          .flatMap((group) => group.options)
          .flatMap((option) => {
            if (!isFamily(option))
              return value.has(option.value) ? [option.label] : [];
            // A whole family reads as the family ("A" rather than "A1, A2"); a partial one is still its
            // members.
            const selected = option.options.filter((child) =>
              value.has(child.value),
            );
            return selected.length === option.options.length
              ? [option.label]
              : selected.map((child) => child.label);
          })
          .join(", ");

  const toggle = (option: string) => {
    const next = new Set(value);
    if (!next.delete(option)) next.add(option);
    onChange(next);
  };

  // Selects all of a family if any member is unselected, so a partly-selected family fills rather than
  // clears.
  const toggleFamily = (family: MultiSelectFamily) => {
    const values = family.options.map((o) => o.value);
    const next = new Set(value);
    if (values.every((v) => next.has(v)))
      for (const v of values) next.delete(v);
    else for (const v of values) next.add(v);
    onChange(next);
  };

  return (
    // Fixed width so the row beside it doesn't reflow as classes are picked; wider on touch (`compact` is the
    // mouse case, see globals.css).
    <div className={cn("relative w-32 compact:w-28", className)} ref={rootRef}>
      <DropdownField
        chevron={ChevronDown}
        clearLabel="Clear classes"
        disabled={disabled}
        expanded={open}
        fieldRef={fieldRef}
        label={label}
        onClear={value.size > 0 ? () => onChange(new Set()) : undefined}
        onClick={() => setOpen((o) => !o)}
        summary={summary}
      />
      {open && rect && (
        <DropdownPanel className="w-44" panelRef={panelRef} rect={rect}>
          {groups.map((group) => (
            <div key={group.label}>
              {/* Styled as a mode row in the filter list, so the two lists name a mode the same way. Same
                  px-2 / size-4 / gap-2 as an option row, so the pictogram sits in the check column; the slot
                  is laid out with or without an image. */}
              <div className="flex items-center gap-2 px-2 pb-0.5 pt-1.5 text-sm font-semibold compact:text-xs">
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {group.image && (
                    // The mode roundel: a local SVG with its own fill, so no tinting (see app/lib/modes.ts).
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      alt=""
                      className="vehicle-pictogram size-4 select-none"
                      src={`/pictograms/${group.image}.svg`}
                    />
                  )}
                </span>
                {group.label}
              </div>
              <ul>
                {group.options.map((option) =>
                  isFamily(option) ? (
                    <React.Fragment key={option.label}>
                      <DropdownOption
                        // A family's count is its members', as the map counts it when the family row
                        // selects them all.
                        count={option.options.reduce(
                          (total, child) => total + (child.count ?? 0),
                          0,
                        )}
                        label={option.label}
                        onClick={() => toggleFamily(option)}
                        selected={option.options.every((o) =>
                          value.has(o.value),
                        )}
                      />
                      {option.options.map((child) => (
                        <DropdownOption
                          count={child.count}
                          indent
                          key={child.value}
                          label={child.label}
                          onClick={() => toggle(child.value)}
                          selected={value.has(child.value)}
                        />
                      ))}
                    </React.Fragment>
                  ) : (
                    <DropdownOption
                      count={option.count}
                      key={option.value}
                      label={option.label}
                      onClick={() => toggle(option.value)}
                      selected={value.has(option.value)}
                    />
                  ),
                )}
              </ul>
            </div>
          ))}
        </DropdownPanel>
      )}
    </div>
  );
}
