import { Loader2, Locate, LocateFixed, LocateOff } from "lucide-react";
import React from "react";
import {
  startLocating,
  stopLocating,
  useLocation,
} from "../hooks/useGeolocation";
import { cn } from "../lib/cn";

/** The locate button — the app's only way in to the GPS.
 *
 *  One control with three meanings, which is how every map does it, so the icon has to carry the state:
 *    off / denied / unavailable → press to arm (this is what triggers the permission prompt)
 *    locating                   → waiting on a first fix; a press cancels
 *    tracking, camera armed     → the dot is being followed; a press turns the GPS off
 *    tracking, camera let go    → the user has panned away; a press re-centres without re-prompting
 *
 *  `denied` stays pressable on purpose. The browser won't prompt again, so the press can't succeed
 *  today — but the user who just unblocked us in site settings has no other way to tell us, and a dead
 *  control gives them nothing to press. The label says what happened either way.
 *
 *  Where it SITS is not this component's business: it's handed to BottomSheet as its `aside` on mobile,
 *  which rides it above the sheet's top edge. */
export function LocateFab() {
  const { following, status } = useLocation();

  const { glyph, label } =
    status === "denied"
      ? { glyph: LocateOff, label: "Location access is blocked" }
      : status === "unavailable"
        ? { glyph: LocateOff, label: "Location is unavailable" }
        : status === "locating"
          ? { glyph: Loader2, label: "Finding your location" }
          : following
            ? { glyph: LocateFixed, label: "Stop showing my location" }
            : status === "tracking"
              ? { glyph: Locate, label: "Centre on my location" }
              : { glyph: Locate, label: "Show my location" };
  const Glyph = glyph;

  return (
    <button
      aria-label={label}
      aria-pressed={following}
      // size-12: the 48px touch target a floating map control needs, and the standard FAB size. Solid,
      // like the sheet it rides above rather than the glass side panels — it sits over a busy map at
      // thumb height, where translucency costs legibility for nothing.
      className="pointer-events-auto flex size-12 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      onClick={() => (following ? stopLocating() : startLocating())}
      title={label}
      type="button"
    >
      <Glyph
        className={cn(
          "size-6",
          status === "locating" && "animate-spin",
          // Blue only while the camera is actually on the dot — the tint is the "you are centred"
          // signal, so a press that re-centres has to visibly change something.
          following && status === "tracking" && "text-safety-blue",
        )}
      />
    </button>
  );
}
