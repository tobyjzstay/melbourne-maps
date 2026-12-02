import { Compass, Loader2, Locate, LocateOff } from "lucide-react";
import React from "react";
import {
  releaseLocation,
  startLocating,
  stopFollowing,
  toggleHeadingUp,
  useLocation,
} from "../hooks/useGeolocation";
import { SelectedContext } from "../map/maps";
import { cn } from "../lib/cn";

/** The locate button: the app's only way in to the GPS, and to heading-up. Modelled on Google Maps.
 *
 *  Presses cycle: centre on me, face my way (a compass), let go. States:
 *    off / denied / unavailable → press to arm (this triggers the permission prompt)
 *    locating                   → waiting on a first fix
 *    tracking, camera let go    → panned away; a press re-centres without re-prompting
 *    tracking, camera armed     → press for heading-up, and press that to release the camera
 *
 *  With a vehicle open it is a plain in/out switch: useVehicleFollow frames you and the vehicle together,
 *  so there is no "camera on the dot" state, and heading-up is wrong for a two-point fit.
 *
 *  It never tilts; pitch belongs to CompassFab alone, so the two compose. Panning away drops the follow
 *  (see stopFollowing) but leaves heading-up armed for when you return; the release press doesn't.
 *  Releasing frees the camera and magnetometer only: the GPS watch and dot stay until the page closes
 *  (stopLocating() exists, but nothing in the UI reaches it).
 *
 *  `denied` stays pressable: the browser won't prompt again, but a user who just unblocked us in site
 *  settings has no other way to tell us. Placement is the caller's (BottomSheet's `aside` on mobile). */
export function LocateFab() {
  const { following, status, headingUp } = useLocation();
  const { selected } = React.useContext(SelectedContext);
  // Arming the follow with a vehicle open frames the two of you rather than centring on you.
  const pairing = !!selected?.vehicle;
  const joined = pairing && following && status === "tracking";
  // The camera is on the dot, so a press has nothing to centre and means steps 2 and 3 of the cycle.
  const armed = following && status === "tracking" && !pairing;
  // One glyph per state: plain crosshair when the camera is yours to take, lit while it is on you, the
  // compass only while the device turns the map. (The compass from the moment you centred made steps 2
  // and 3 look identical.)

  const { glyph, label } =
    status === "denied"
      ? { glyph: LocateOff, label: "Location access is blocked" }
      : status === "unavailable"
        ? { glyph: LocateOff, label: "Location is unavailable" }
        : status === "locating"
          ? { glyph: Loader2, label: "Finding your location" }
          : pairing
            ? {
                glyph: Locate,
                label: joined
                  ? "Leave my location out of the view"
                  : "Include my location in the view",
              }
            : armed
              ? {
                  glyph: headingUp ? Compass : Locate,
                  label: headingUp
                    ? "Stop following my location"
                    : "Turn the map to face my way",
                }
              : status === "tracking"
                ? { glyph: Locate, label: "Centre on my location" }
                : { glyph: Locate, label: "Show my location" };
  const Glyph = glyph;

  return (
    <button
      aria-label={label}
      // Matches the lit glyph. Not `headingUp`, which is a step within the pressed state.
      aria-pressed={pairing ? joined : following}
      // size-12: the 48px touch target and standard FAB size. Solid like the sheet, not glass like the side
      // panels: it sits over a busy map at thumb height.
      className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      // A vehicle is the only selection the camera follows continuously; arming this then frames the
      // pair (useVehicleFollow), and maps.tsx handles the reverse. Other selections' focus is a finished
      // one-shot fit, so there's nothing to stand down (clearing `autoFocus` would also stop the lists
      // auto-scrolling). Called straight from the handler: iOS grants the device-orientation permission
      // only to a gesture.
      onClick={() =>
        joined
          ? // Out of the joint frame only: the watch and dot stay, so pressing back in re-prompts nobody.
            stopFollowing()
          : armed
            ? // Steps 2 and 3. The release leaves the map's bearing; the tilt toggle faces north.
              headingUp
              ? releaseLocation()
              : toggleHeadingUp()
            : startLocating()
      }
      title={label}
      type="button"
    >
      <Glyph
        className={cn(
          "size-6",
          status === "locating" && "animate-spin",
          // The "you are centred" signal, so a re-centring press visibly changes something.
          (armed || joined) && "text-safety-blue",
        )}
      />
    </button>
  );
}
