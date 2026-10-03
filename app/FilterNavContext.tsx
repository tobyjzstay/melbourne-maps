import type { Route } from "@/types/route";
import React from "react";

// Lets a route badge outside the filters panel open that route IN the filters panel — its mode section
// expanded and its row's variants open, exactly as clicking the row itself does.
//
// Provided by ResponsiveLayout, which owns the accordion state (openMode/openRoute) and hands it to
// Filters as props. The badges that need this sit in a different subtree — the selection panel, several
// levels down — so a context is the only way across without threading the state through every panel.
//
// DESKTOP ONLY, which is why revealRoute is nullable rather than a no-op: tablet and mobile show one
// panel at a time, so revealing a route there would have to replace the selection the badge was read
// from. A null callback is the signal to render the badge as plain, non-interactive text.
export const FilterNavContext = React.createContext<{
  revealRoute: ((route: Route) => void) | null;
}>({ revealRoute: null });
