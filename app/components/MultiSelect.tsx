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
  /** Shown muted after the label — how many of this class are running. Omitted where there is nothing
   *  to count. */
  count?: number;
  label: string;
  value: string;
};

/** A family of options inside a group — several classes that are variants of one thing (A1/A2, XT1/XT2).
 *  Its own row selects or clears the whole family, and reads as checked when every member is. */
export type MultiSelectFamily = { label: string; options: MultiSelectOption[] };

export type MultiSelectGroup = {
  /** Pictogram name for the group heading (public/pictograms/<image>.svg), where the group has one. */
  image?: string;
  label: string;
  /** Options, some of which may be a family of related ones. A family of one is not worth the nesting,
   *  so callers pass those as plain options. */
  options: (MultiSelectFamily | MultiSelectOption)[];
};

const isFamily = (
  option: MultiSelectFamily | MultiSelectOption,
): option is MultiSelectFamily => "options" in option;

/** A dropdown that picks SEVERAL values — the Select beside it with checkable rows and no auto-close.
 *
 *  Nothing selected means NO filter rather than an empty one, which is the reading every caller wants:
 *  a filter you haven't set yet shouldn't hide everything. The field says so in its summary. */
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
  /** Shown when nothing is picked — "the filter is off", not "nothing matches". */
  emptyLabel: string;
  groups: MultiSelectGroup[];
  /** Accessible name for the control (the field is a button, not a native select). */
  label: string;
  onChange: (value: Set<string>) => void;
  value: Set<string>;
}) {
  const { fieldRef, open, panelRef, rect, rootRef, setOpen } = useDropdown();

  // Closed-state summary: the names themselves, in the order the panel lists them rather than the order
  // they were clicked, so the same selection always reads the same way. The field truncates, so a long
  // selection ends mid-list — which still says more than a count would.
  const summary =
    value.size === 0
      ? emptyLabel
      : groups
          .flatMap((group) => group.options)
          .flatMap((option) => {
            if (!isFamily(option))
              return value.has(option.value) ? [option.label] : [];
            // A whole family reads as the family: "A" rather than "A1, A2", which is what the family row
            // says when you select it and what someone would say out loud. Only when EVERY member is in
            // — a partial family is still its members, since naming the family would claim the rest.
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

  // A family row takes the whole family with it: all of them if any is unselected, none once they are
  // all in. Partly-selected therefore fills rather than clears, which is the move that gets you to a
  // whole family in one click.
  const toggleFamily = (family: MultiSelectFamily) => {
    const values = family.options.map((o) => o.value);
    const next = new Set(value);
    if (values.every((v) => next.has(v)))
      for (const v of values) next.delete(v);
    else for (const v of values) next.add(v);
    onChange(next);
  };

  return (
    // A fixed width rather than one that follows the content: the row beside it shouldn't reflow as
    // classes are picked. Wider on touch, where the whole row is roomier and there is more screen to
    // spend; the summary truncates into whichever it is, and the panel is where a long selection is read
    // in full. (`compact` is the desktop-with-a-mouse case — see globals.css.)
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
              {/* Styled as a mode row in the filter list — pictogram, then the name in the ordinary text
                  colour at semibold — so the two lists name a mode the same way. Same px-2 / size-4 /
                  gap-2 as an option row below, so the pictogram sits in the options' check column and
                  the name starts where their labels do. The slot is laid out whether or not the group
                  has an image, for the same reason the check column is. */}
              <div className="flex items-center gap-2 px-2 pb-0.5 pt-1.5 text-sm font-semibold compact:text-xs">
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {group.image && (
                    // The mode roundel, as the filter list and the markers draw it. Local SVG with its
                    // own fill, so no tinting here — see app/lib/modes.ts.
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
                        // A family's count is its members' — the same arithmetic the map does when the
                        // family row selects them all.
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
