import React from "react";

// Lets a deep panel child ask the mobile bottom sheet to react to its own layout changes:
//   raise()     — jump the sheet to full (so the search results dropdown isn't clipped)
//   remeasure() — re-track the sheet height to the header's current size frame-by-frame for a moment, so an
//                 animated header change grows/shrinks the sheet in sync, keeping the content below anchored.
// Provided by ResponsiveLayout; both no-ops on desktop/tablet (panels are full-height).
export const SheetContext = React.createContext<{
  raise: () => void;
  remeasure: () => void;
}>({
  raise: () => {},
  remeasure: () => {},
});
