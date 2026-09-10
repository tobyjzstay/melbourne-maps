import React from "react";

// Lets a deep panel child ask the mobile bottom sheet to react to its own layout changes:
//   raise()     — jump the sheet to full (the search bar, so its results dropdown isn't clipped)
//   remeasure() — re-track the sheet height to the header's CURRENT size, frame-by-frame for a moment, so
//                 an animated header change (the Filters toggle-row opening) grows/shrinks the sheet in
//                 sync — keeping content below it (the search) visually anchored.
// Provided by ResponsiveLayout (which owns the snap); both no-ops on desktop/tablet (panels are full-height).
export const SheetContext = React.createContext<{
  raise: () => void;
  remeasure: () => void;
}>({
  raise: () => {},
  remeasure: () => {},
});
