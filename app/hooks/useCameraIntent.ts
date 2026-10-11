import React from "react";

/** WHAT SHAPE THE CAMERA IS MEANT TO BE IN — one answer for the whole app.
 *
 *  A module-level store for the same reason useGeolocation is one: there is a single camera, and more
 *  than one place needs to agree about it. CompassFab is the only CONTROL, but the vehicle follow has to
 *  know, because a followed vehicle re-commands the camera several times a minute and every one of those
 *  easeTo calls either carries these along or quietly undoes them.
 *
 *  INTENT, NOT MEASUREMENT. `map.getPitch()` during an ease is the angle the camera is sliding through,
 *  which is the state being LEFT — read it to decide anything and a second press mid-animation does the
 *  same thing twice. This is what was last asked for, so two readers reach the same conclusion at the
 *  same moment, and they agree about where the camera is going rather than racing to describe where it
 *  is. CompassFab syncs `tilted` back from the real pitch once the camera has come to rest, so a tilt
 *  dragged by hand still arrives here.
 */
export type CameraIntent = {
  /** Point the camera along the followed vehicle's direction of travel while the camera is framing the
   *  user AND that vehicle.
   *
   *  Only that pairing. On a vehicle alone the heading comes with the tilt — looking along the track is
   *  what a tilted follow IS — so there is nothing separate to ask for. A pair fit has no angle of its
   *  own and tilting it is meaningless, which leaves rotation as the only thing the toggle can usefully
   *  do there, so that is what it does. Cleared whenever the pairing ends; see useVehicleFollow. */
  facingVehicle: boolean;
  /** The map is meant to be pitched. Outlives any selection — the tilt is a property of the MAP, not of
   *  whatever is open in the panel, so closing a vehicle leaves the camera as the user set it. */
  tilted: boolean;
};

// Also the server snapshot, which must be a STABLE reference for useSyncExternalStore — so it is this
// same object rather than a fresh literal per call.
const FLAT: CameraIntent = { facingVehicle: false, tilted: false };

let state: CameraIntent = FLAT;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function publish(next: Partial<CameraIntent>) {
  // Reference equality is the re-render gate for every reader, so an unchanged write must not make a new
  // object. The follow effect writes `facingVehicle: false` on most of its passes.
  if (
    Object.entries(next).every(
      ([key, value]) => state[key as keyof CameraIntent] === value,
    )
  )
    return;
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** The intent outside React — for the follow's command-dedupe, which runs in a ref. */
export function cameraIntent(): CameraIntent {
  return state;
}

export function setMapTilted(tilted: boolean) {
  publish({ tilted });
}

export function setFacingVehicle(facingVehicle: boolean) {
  publish({ facingVehicle });
}

export function useCameraIntent(): CameraIntent {
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => FLAT,
  );
}
