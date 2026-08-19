import React from "react";

// Lets a deep panel child (the search bar) ask the mobile bottom sheet to expand, so an overlay it opens
// (the search results dropdown) isn't clipped by the sheet's overflow-hidden box at a low snap. Provided by
// ResponsivePanels (which owns the snap); a no-op on desktop/tablet, whose panels are already full-height.
export const SheetContext = React.createContext<{ raise: () => void }>({
  raise: () => {},
});
