"use client";

import React from "react";
import { SearchBar } from "./filters/SearchBar";
import { cn } from "./lib/cn";
import { useLayoutMode } from "./useLayoutMode";

// The app's floating-panel look (light, blurred, ringed) — same as the Panel component.
const PANEL =
  "rounded-xl bg-ptv-black-10/80 text-text shadow-2xl ring-1 ring-white/20 backdrop-blur";

// The search bar floats over the map (no longer inside the filter panel):
//   desktop — a panel at the top-centre of the screen, capped at the panel width (w-80)
//   tablet  — a panel centred in the band right of the left side panel (edge ≈344px) to the screen edge
//   mobile  — NOT rendered here: it lives inside the bottom sheet under the Melbourne Maps header (see
//             app/filters/index.tsx), and focusing it raises the sheet to full (SheetContext.raise).
export function FloatingSearch() {
  const mode = useLayoutMode();
  const [focused, setFocused] = React.useState(false);

  // Mobile renders the search inside the sheet (Filters), so nothing floats here.
  if (mode === "mobile") return null;

  // Tablet — a floating panel centred in the band right of the left side panel (≤w-80). Absolute; the
  // pointer-events-none container lets map clicks through its empty area, only the card is interactive.
  if (mode === "tablet") {
    return (
      <div className="pointer-events-none absolute left-[344px] right-3 top-3 z-20 flex justify-center">
        <div
          className={cn(
            "pointer-events-auto flex max-h-[calc(100vh-1.5rem)] w-full max-w-80 flex-col overflow-hidden",
            PANEL,
          )}
        >
          <SearchBar focused={focused} setFocused={setFocused} />
        </div>
      </div>
    );
  }

  // Desktop — a FLOW flex-1 slot (no positioning of its own): ResponsivePanels drops it into the top flex
  // row between the left and right panels. The slot fills all the middle space (so the right panel stays
  // flush right) while the card inside is centred and capped at max-w-120, shrinking (min-w-0) as the
  // window narrows. overflow-hidden keeps the scrolling results within the rounded edge.
  return (
    <div className="pointer-events-none flex min-w-0 flex-1 justify-center">
      <div
        className={cn(
          "pointer-events-auto flex max-h-[calc(100vh-1.5rem)] w-full max-w-120 flex-col overflow-hidden",
          PANEL,
        )}
      >
        <SearchBar focused={focused} setFocused={setFocused} />
      </div>
    </div>
  );
}
