import React from "react";

/** The shape the camera is meant to be in, one answer for the whole app.
 *
 *  A module-level store because there is one camera and several places must agree: CompassFab controls
 *  it, but a followed vehicle re-commands the camera several times a minute, and each easeTo either
 *  carries these along or quietly undoes them.
 *
 *  Intent, not measurement: `map.getPitch()` mid-ease is the state being left, so a second press during
 *  the animation would do the same thing twice. CompassFab syncs `tilted` back from the real pitch once
 *  the camera rests, so a tilt dragged by hand still arrives here. */
export type CameraIntent = {
  /** Point the camera along the followed vehicle's travel while framing the user and that vehicle. Only
   *  that pairing: on a vehicle alone the heading comes with the tilt, and a pair fit has no angle of
   *  its own to tilt. Cleared whenever the pairing ends; see useVehicleFollow. */
  facingVehicle: boolean;
  /** Outlives any selection: the tilt belongs to the map, so closing a vehicle leaves the camera as the
   *  user set it. */
  tilted: boolean;
};

// Also the server snapshot, which must be a stable reference for useSyncExternalStore.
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

/** For the follow's command-dedupe, which runs in a ref. */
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
