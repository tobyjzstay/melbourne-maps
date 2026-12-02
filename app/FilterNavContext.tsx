import type { Route } from "@/types/route";
import React from "react";

// Lets a route badge outside the filters panel open that route in the filters panel (mode section
// expanded, variants open). A context because the badges sit several levels down in the selection
// panel, a different subtree from the accordion state ResponsiveLayout owns.
//
// Desktop only: tablet and mobile show one panel at a time, so revealing a route would replace the
// selection the badge was read from. A null revealRoute means render the badge as plain text.
export const FilterNavContext = React.createContext<{
  revealRoute: ((route: Route) => void) | null;
}>({ revealRoute: null });
