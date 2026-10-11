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

/** The locate button — the app's only way in to the GPS, and the way in to heading-up.
 *
 *  One control with several meanings, which is how every map does it, so the icon has to carry the
 *  state:
 *    off / denied / unavailable → press to arm (this is what triggers the permission prompt)
 *    locating                   → waiting on a first fix
 *    tracking, camera let go    → the user has panned away; a press re-centres without re-prompting
 *    tracking, camera armed     → a COMPASS; pressing it turns the map to face the way the device is
 *                                 pointed, and pressing THAT lets the camera go again
 *
 *  So the presses are a three-step cycle — centre on me, face my way, let go — rather than a pair of
 *  two-state toggles. The compass press used to swing back to north-up, which was a second control for
 *  a bearing the tilt toggle already resets (going flat faces north), and it left no press anywhere on
 *  this button that released the camera. Making the third press the release gives each one its own job.
 *
 *  EXCEPT WITH A VEHICLE OPEN, where it is a plain in/out switch instead. Arming the follow while a
 *  vehicle is selected does not centre on you — useVehicleFollow frames the PAIR, you and the vehicle,
 *  at whatever zoom shows both — so there is no "camera is on the dot" state for a compass to mean, and
 *  heading-up is the wrong camera for a two-point fit anyway (that path deliberately applies neither
 *  bearing nor tilt). The only question left is whether you are IN the frame, so that is what the press
 *  asks. Pressing out leaves the watch and the dot alone; it is the camera that stops including you.
 *
 *  Modelled on Google Maps, where centring on yourself turns the control into a compass. It does NOT
 *  tilt: the compass was briefly a second way into 3D, which left two controls a few pixels apart both
 *  claiming the pitch and each able to undo the other. Tilt belongs to CompassFab alone, and this button
 *  only ever turns the map — so the two compose, and you can face your heading on a flat map, or tilt a
 *  north-up one, without either press disturbing the other's angle. Panning away also drops the follow
 *  (see stopFollowing), so the compass goes back to being a crosshair the moment the camera leaves the
 *  dot — but a pan leaves the compass armed for when you come back, where the third press does not.
 *
 *  LETTING GO IS NOT THE OFF SWITCH. The third press releases the CAMERA and the magnetometer; the GPS
 *  watch and the dot stay. stopLocating() still exists and still tears the session down, but nothing in
 *  the UI reaches it, so an armed watch runs until the page is closed. A deliberate call, and a real
 *  trade: if it needs an answer it belongs somewhere that isn't this button.
 *
 *  `denied` stays pressable on purpose. The browser won't prompt again, so the press can't succeed
 *  today — but the user who just unblocked us in site settings has no other way to tell us, and a dead
 *  control gives them nothing to press. The label says what happened either way.
 *
 *  Where it SITS is not this component's business: it's handed to BottomSheet as its `aside` on mobile,
 *  which rides it above the sheet's top edge. */
export function LocateFab() {
  const { following, status, headingUp } = useLocation();
  const { selected } = React.useContext(SelectedContext);
  // A vehicle is open, so arming the follow frames the two of you rather than centring on you.
  const pairing = !!selected?.vehicle;
  // Currently IN that joint frame — the state the press drops you out of.
  const joined = pairing && following && status === "tracking";
  // The camera is on the dot — the one state where a press has nothing left to centre and can mean
  // something else, so it is where steps 2 and 3 of the cycle live. Never while pairing: the camera is
  // on the pair, not on you.
  const armed = following && status === "tracking" && !pairing;
  // ONE GLYPH PER STATE, which is the whole point of a cycle: a plain crosshair when the camera is
  // yours to take, a LIT crosshair while it is on you, and the compass only once the map is actually
  // being turned by the device. Showing the compass from the moment you centred — as this did — drew
  // step 3 over step 2, so two different presses looked identical and the icon stopped being a
  // readout. Lit is `armed`, so it covers both steps the compass does not distinguish.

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
      // Whether the camera is currently YOURS — the same thing the lit glyph says, so the two cannot
      // disagree. Not `headingUp`: that is a step within the pressed state, not the pressed state, and
      // a control that un-pressed itself halfway through its own cycle would be lying about step 2.
      aria-pressed={pairing ? joined : following}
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
      onClick={() =>
        joined
          ? // OUT of the joint frame, without tearing the session down: the watch keeps running and the
            // dot stays drawn, so pressing back in costs nothing and re-prompts nobody. Only the camera
            // stops accounting for you, which drops useVehicleFollow back to following the vehicle alone.
            stopFollowing()
          : armed
            ? // Step 2 then step 3 of the cycle above. The release leaves the map pointed where the
              // compass left it: letting go is not a request to move, and the tilt toggle is what faces
              // north. Re-centring later levels it, since that IS a request to move.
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
          // Blue only while the camera is actually on the dot — the tint is the "you are centred"
          // signal, so a press that re-centres has to visibly change something.
          (armed || joined) && "text-safety-blue",
        )}
      />
    </button>
  );
}
