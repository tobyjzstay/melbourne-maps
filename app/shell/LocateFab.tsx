import { Compass, Loader2, Locate, LocateOff } from "lucide-react";
import React from "react";
import {
  startLocating,
  toggleThreeD,
  useLocation,
} from "../hooks/useGeolocation";
import { cn } from "../lib/cn";

/** The locate button — the app's only way in to the GPS, and the way in to heading-up.
 *
 *  One control with several meanings, which is how every map does it, so the icon has to carry the
 *  state:
 *    off / denied / unavailable → press to arm (this is what triggers the permission prompt)
 *    locating                   → waiting on a first fix
 *    tracking, camera let go    → the user has panned away; a press re-centres without re-prompting
 *    tracking, camera armed     → a COMPASS; pressing it tilts the map and turns it to face the way the
 *                                 device is pointed, and pressing again lays it flat
 *
 *  Modelled on Google Maps, where centring on yourself turns the control into a compass and the compass
 *  is the way into the tilted view. Panning away drops the follow (see stopFollowing), so the compass
 *  goes back to being a crosshair the moment the camera is no longer on the dot.
 *
 *  THERE IS NO LONGER AN OFF SWITCH HERE. The press that used to stop the watch is what now toggles the
 *  tilt, matching Google — a deliberate call, and a real trade: stopLocating() still exists and still
 *  tears the session down, but nothing in the UI reaches it, so an armed watch now runs until the page
 *  is closed. If that needs an answer it belongs somewhere that isn't this button.
 *
 *  `denied` stays pressable on purpose. The browser won't prompt again, so the press can't succeed
 *  today — but the user who just unblocked us in site settings has no other way to tell us, and a dead
 *  control gives them nothing to press. The label says what happened either way.
 *
 *  Where it SITS is not this component's business: it's handed to BottomSheet as its `aside` on mobile,
 *  which rides it above the sheet's top edge. */
export function LocateFab() {
  const { following, status, threeD } = useLocation();
  // The compass stands in for the crosshair only once the camera is actually ON the dot — which is the
  // one state where a second press has nothing left to centre and can mean something else.
  const compass = following && status === "tracking";

  const { glyph, label } =
    status === "denied"
      ? { glyph: LocateOff, label: "Location access is blocked" }
      : status === "unavailable"
        ? { glyph: LocateOff, label: "Location is unavailable" }
        : status === "locating"
          ? { glyph: Loader2, label: "Finding your location" }
          : compass
            ? {
                glyph: Compass,
                label: threeD ? "Flatten the map" : "Tilt the map to face my way",
              }
            : status === "tracking"
              ? { glyph: Locate, label: "Centre on my location" }
              : { glyph: Locate, label: "Show my location" };
  const Glyph = glyph;

  return (
    <button
      aria-label={label}
      // What the press TOGGLES, which is the tilt once the control is a compass. While it is still a
      // crosshair the press centres rather than toggling, so it reports the follow instead.
      aria-pressed={compass ? threeD : following}
      // size-12: the 48px touch target a floating map control needs, and the standard FAB size. Solid,
      // like the sheet it rides above rather than the glass side panels — it sits over a busy map at
      // thumb height, where translucency costs legibility for nothing.
      className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      // Nothing else to stand down. A VEHICLE is the only selection the camera follows continuously, and
      // arming this while one is focused is the one way to get both (useVehicleFollow then frames the
      // pair) — the other direction releases this, see maps.tsx. Every other selection's focus is a
      // one-shot fit that has already finished, so there is no camera to take from it. This used to
      // clear `autoFocus` for those, which did nothing for the camera and quietly switched off the
      // panel's list auto-scroll — that flag means "keep the lists on the current stop" for a static
      // selection, not "follow it".
      // Called straight from the handler, not through an effect: iOS only grants the device-orientation
      // permission that heading-up needs to a user gesture.
      onClick={() => (compass ? toggleThreeD() : startLocating())}
      title={label}
      type="button"
    >
      <Glyph
        className={cn(
          "size-6",
          status === "locating" && "animate-spin",
          // Blue only while the camera is actually on the dot — the tint is the "you are centred"
          // signal, so a press that re-centres has to visibly change something.
          compass && "text-safety-blue",
        )}
      />
    </button>
  );
}
