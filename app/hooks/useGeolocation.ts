import React from "react";
import { startHeading, stopHeading } from "./useDeviceHeading";

/** WHERE THE DEVICE IS — one geolocation session for the whole app.
 *
 *  A module-level store rather than a context or component state, for the same reason the media queries
 *  next door are one: the browser resource IS a singleton. `watchPosition` is a hardware session — the
 *  platform prompts once, wakes the GPS once, and bills the battery once — so the layer that draws the
 *  dot and the button that arms it have to be two views of ONE session rather than two sessions. Nothing
 *  in here runs until something calls startLocating(): an app that never asks never prompts, so merely
 *  loading the map does not put a permission bar in front of the user.
 */

export type LocationFix = {
  /** Radius in metres of the circle the position is somewhere inside — at the 95% confidence the
   *  Geolocation API specifies, which is also what MapLibre's own GeolocateControl documents for its
   *  accuracy circle. Exactly what the halo around the dot draws. Always present; the spec requires it. */
  accuracy: number;
  lat: number;
  lon: number;
};

export type LocationStatus =
  /** No watch running: never armed, or the user disarmed it. */
  | "off"
  /** Armed, no fix yet — the permission prompt is sitting open, or the GPS is warming up. */
  | "locating"
  /** At least one fix in hand. The watch stays up, so this tracks the user as they move. */
  | "tracking"
  /** Permission refused. Terminal for this page load: the browser will not prompt again, and a retry
   *  fails without asking, so the button says so rather than pretending it can try. */
  | "denied"
  /** No geolocation API at all, or there is one and the device cannot get a fix from it. */
  | "unavailable";

export type LocationState = {
  fix: LocationFix | null;
  /** Whether the CAMERA is tracking the fix. Armed by the button and dropped by a user pan — the rule
   *  useVehicleFollow already applies to a followed vehicle, so location-follow never fights the hand
   *  either. It lives here, rather than in the button, because the map is what cancels it and the button
   *  is what renders it. */
  following: boolean;
  /** HEADING-UP: the camera is turned to face the way the device is pointed. Rotation only — the tilt
   *  is CompassFab's (see useCameraIntent), and the two are independent.
   *
   *  It lives beside `following` rather than in the button because it is a property of the CAMERA, and
   *  because the same control renders both. Deliberately NOT cleared by a pan: `following` says whether
   *  the camera is on the dot, this says which way the camera is pointed, and panning away changes only
   *  the first. Clearing it would leave the button offering to turn a map it is already turning. */
  headingUp: boolean;
  status: LocationStatus;
};

// Also the server snapshot, which must be a STABLE reference for useSyncExternalStore — so it is this
// same object rather than a fresh literal per call.
const OFF: LocationState = {
  fix: null,
  following: false,
  status: "off",
  headingUp: false,
};

let state: LocationState = OFF;
let watchId: number | null = null;
const listeners = new Set<() => void>();

function publish(next: Partial<LocationState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

function clearWatch() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}

/** Arm the session: start watching if we aren't, and (re-)arm the camera follow either way.
 *
 *  Both jobs, because the button has both meanings — the first press starts the GPS, and a press after
 *  the user has panned away re-centres on it. The watch itself is only ever started once; asking the
 *  platform for a second one for the same session would prompt nothing but would run two GPS sessions. */
export function startLocating() {
  if (typeof navigator === "undefined" || !navigator.geolocation) {
    publish({ status: "unavailable" });
    return;
  }
  publish({ following: true, status: state.fix ? "tracking" : "locating" });
  if (watchId != null) return;
  watchId = navigator.geolocation.watchPosition(
    (position) =>
      publish({
        status: "tracking",
        fix: {
          accuracy: position.coords.accuracy,
          lat: position.coords.latitude,
          lon: position.coords.longitude,
        },
      }),
    (error) => {
      // PERMISSION_DENIED is terminal — the watch is dead and will never call back, so drop it and say
      // so. POSITION_UNAVAILABLE and TIMEOUT are not: a watch that can't see the sky right now can call
      // back the moment it can, so keep it up and only report a problem while we have nothing to show.
      if (error.code === error.PERMISSION_DENIED) {
        clearWatch();
        publish({ fix: null, following: false, status: "denied" });
      } else if (!state.fix) publish({ status: "unavailable" });
    },
    // High accuracy because the whole point is which side of the road (which tram stop) the user is
    // standing at. `maximumAge` lets the first callback answer from the platform's last fix instead of
    // waiting on the GPS, so the dot appears at once and sharpens a second later.
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
  );
}

/** Disarm completely: stop the GPS and forget the fix, so the dot goes away.
 *
 *  The off switch exists deliberately. A watch nothing can stop is a battery and privacy cost the user
 *  has no way to withdraw, so the button cycles back to here rather than only ever escalating. */
export function stopLocating() {
  clearWatch();
  stopHeading();
  publish(OFF);
}

/** Turn the map to face the way the device is pointed, and back to north-up. The compass press, and the
 *  only thing that changes it: a pan leaves it alone (see LocationState.headingUp).
 *
 *  ROTATION ONLY. This used to tilt as well, so the compass was a second way into 3D; the tilt is now
 *  the FAB above it (CompassFab), which owns pitch for the whole map. The two are independent — you can
 *  face your heading flat, or tilt a north-up map — and neither press disturbs the other's angle.
 *
 *  Arms the compass on the way in and drops it on the way out, so the magnetometer is only running
 *  while something is actually pointed by it. Called straight from the button's click handler because
 *  iOS only grants the orientation permission to a user gesture. */
export function toggleHeadingUp() {
  const next = !state.headingUp;
  if (next) void startHeading();
  else stopHeading();
  publish({ headingUp: next });
}

/** Stop the camera following, keeping the fix and the watch. What a user pan means: they want to look
 *  somewhere else, not to turn the GPS off. Leaves `headingUp` alone deliberately — see LocationState. */
export function stopFollowing() {
  if (state.following) publish({ following: false });
}

/** Let the camera go, compass and all — the last step of the locate button's cycle.
 *
 *  Distinct from stopFollowing, which a PAN calls: panning away says "let me look elsewhere for a
 *  moment" and the compass should still be armed when you come back, whereas pressing the button here is
 *  an explicit "I'm done", so the magnetometer stops with it. The GPS watch and the dot both survive
 *  either way; stopLocating is the only thing that tears those down. */
export function releaseLocation() {
  stopHeading();
  publish({ following: false, headingUp: false });
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useLocation(): LocationState {
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => OFF,
  );
}
