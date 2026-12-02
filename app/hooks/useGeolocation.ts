import React from "react";
import { startHeading, stopHeading } from "./useDeviceHeading";

/** Where the device is: one geolocation session for the whole app.
 *
 *  A module-level store because `watchPosition` is a hardware singleton (one prompt, one GPS wake, one
 *  battery bill), so the dot layer and the button that arms it must be two views of one session. Nothing
 *  runs until startLocating(), so merely loading the map never puts a permission bar in front of the user.
 */

export type LocationFix = {
  /** Metres, at the 95% confidence the Geolocation API specifies (as MapLibre's GeolocateControl does for
   *  its circle); what the dot's halo draws. Always present; the spec requires it. */
  accuracy: number;
  lat: number;
  lon: number;
};

export type LocationStatus =
  /** No watch running: never armed, or disarmed. */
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
  /** The camera is tracking the fix. Armed by the button and dropped by a user pan, as useVehicleFollow
   *  does for a vehicle. Lives here because the map cancels it and the button renders it. */
  following: boolean;
  /** The camera faces the way the device points. Rotation only: the tilt is CompassFab's (see
   *  useCameraIntent). Deliberately not cleared by a pan: panning moves the camera off the dot, not its
   *  heading, and clearing it would leave the button offering to turn a map it is already turning. */
  headingUp: boolean;
  status: LocationStatus;
};

// Also the server snapshot, which must be a stable reference for useSyncExternalStore.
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

/** Start watching if we aren't, and (re-)arm the camera follow either way: the first press starts the GPS,
 *  a press after panning away re-centres. The watch only ever starts once; a second would run two GPS
 *  sessions. */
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
      // PERMISSION_DENIED is terminal: the watch will never call back. POSITION_UNAVAILABLE and TIMEOUT
      // aren't: a watch that can't see the sky now can call back the moment it can, so keep it and only
      // report a problem while there's nothing to show.
      if (error.code === error.PERMISSION_DENIED) {
        clearWatch();
        publish({ fix: null, following: false, status: "denied" });
      } else if (!state.fix) publish({ status: "unavailable" });
    },
    // High accuracy because the point is which side of the road (which tram stop) the user is at.
    // `maximumAge` lets the first callback answer from the platform's last fix, so the dot appears at once
    // and sharpens a second later.
    { enableHighAccuracy: true, maximumAge: 10_000, timeout: 20_000 },
  );
}

/** Stop the GPS and forget the fix. The off switch is deliberate: a watch nothing can stop is a battery
 *  and privacy cost the user can't withdraw. */
export function stopLocating() {
  clearWatch();
  stopHeading();
  publish(OFF);
}

/** Toggle heading-up. Only this changes it; a pan leaves it alone (see LocationState.headingUp). Rotation
 *  only: CompassFab owns pitch, and neither press disturbs the other's angle.
 *
 *  Arms the compass on the way in and drops it on the way out, so the magnetometer only runs while it
 *  points something. Called straight from the click handler because iOS only grants the orientation
 *  permission to a user gesture. */
export function toggleHeadingUp() {
  const next = !state.headingUp;
  if (next) void startHeading();
  else stopHeading();
  publish({ headingUp: next });
}

/** What a user pan means: look elsewhere, not turn the GPS off. Keeps the fix, the watch and
 *  `headingUp`. */
export function stopFollowing() {
  if (state.following) publish({ following: false });
}

/** The last step of the locate button's cycle: let the camera go, compass and all. Unlike a pan
 *  (stopFollowing), an explicit "I'm done" stops the magnetometer too. The watch and the dot survive;
 *  only stopLocating tears those down. */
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
