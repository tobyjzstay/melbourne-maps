import React from "react";

/** WHICH WAY THE DEVICE IS FACING — one orientation session for the whole app.
 *
 *  A module-level store for the same reason useGeolocation next door is one: the browser resource is a
 *  singleton, and on iOS it is permission-gated, so the control that arms it and the camera that reads
 *  it have to be two views of ONE session. Nothing here runs until startHeading() is called, so a user
 *  who never asks for heading-up never sees a motion-permission prompt.
 *
 *  THIS IS THE COMPASS, NOT THE COURSE. It reports where the phone is POINTED, which is what heading-up
 *  wants — a user standing still and turning on the spot should see the map turn. A GPS course (the
 *  direction of travel) would say nothing at all until they walked.
 */

export type HeadingStatus =
  /** No listener attached: never armed, or disarmed. */
  | "off"
  /** Armed, nothing reported yet — the iOS prompt is open, or the magnetometer is settling. */
  | "waiting"
  /** Readings arriving. */
  | "reading"
  /** Asked and refused. Terminal for this page load, like a denied geolocation watch. */
  | "denied"
  /** No usable orientation events here — every desktop without a magnetometer, and any browser that
   *  reports orientation but cannot say where north is (see `absolute`). */
  | "unavailable";

export type HeadingState = {
  /** Degrees clockwise from TRUE north, or null before the first reading. */
  heading: number | null;
  status: HeadingStatus;
};

// Also the server snapshot, so it must be a stable reference for useSyncExternalStore.
const OFF: HeadingState = { heading: null, status: "off" };

let state: HeadingState = OFF;
const listeners = new Set<() => void>();
let attached: string | null = null;

function publish(next: Partial<HeadingState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** A compass reading differs by a fraction of a degree every event, and each change the store publishes
 *  turns into a camera move — so without a floor the map wobbles continuously while the phone sits
 *  still in a hand. Degrees.
 *
 *  5° rather than a token 1–2°: the magnetometer in a phone is worth a few degrees at best, so below
 *  this a "change" is noise, and the cost of ignoring it is a map that lags a real turn by less than a
 *  twitch of the wrist. */
const MIN_TURN_DEGREES = 5;

function onOrientation(event: DeviceOrientationEvent) {
  // iOS reports a ready-made compass heading, already clockwise from true north.
  const webkit = (event as DeviceOrientationEvent & { webkitCompassHeading?: number })
    .webkitCompassHeading;
  // Elsewhere, `alpha` is counter-clockwise from north and only means north when `absolute` says the
  // reading is earth-referenced. A relative reading is an arbitrary zero — pointing the map at it would
  // be worse than not turning at all, so it counts as unavailable.
  const heading =
    webkit != null && Number.isFinite(webkit)
      ? webkit
      : event.absolute && event.alpha != null
        ? (360 - event.alpha) % 360
        : null;
  if (heading == null) {
    if (state.status === "waiting") publish({ status: "unavailable" });
    return;
  }
  const previous = state.heading;
  if (
    previous != null &&
    Math.abs(((heading - previous + 540) % 360) - 180) < MIN_TURN_DEGREES
  )
    return;
  publish({ heading, status: "reading" });
}

type MaybeRequestable = {
  requestPermission?: () => Promise<"granted" | "denied">;
};

/** Arm the compass. Must be called from a user gesture: on iOS the permission request is only granted
 *  when it comes from one, which is why this is driven by the button press rather than by mount. */
export async function startHeading() {
  if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
    publish({ status: "unavailable" });
    return;
  }
  if (attached) return;
  publish({ status: "waiting" });

  const request = (DeviceOrientationEvent as unknown as MaybeRequestable)
    .requestPermission;
  if (typeof request === "function") {
    try {
      if ((await request()) !== "granted") {
        publish({ heading: null, status: "denied" });
        return;
      }
    } catch {
      // Throws when not called from a user gesture. Nothing to report but the refusal.
      publish({ heading: null, status: "denied" });
      return;
    }
  }

  // `deviceorientationabsolute` is the earth-referenced event where it exists (Chrome/Android); plain
  // `deviceorientation` is what iOS fires, with webkitCompassHeading on it.
  attached =
    "ondeviceorientationabsolute" in window
      ? "deviceorientationabsolute"
      : "deviceorientation";
  window.addEventListener(attached, onOrientation as EventListener);
}

/** Disarm: drop the listener and forget the reading. */
export function stopHeading() {
  if (attached) window.removeEventListener(attached, onOrientation as EventListener);
  attached = null;
  publish(OFF);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function useDeviceHeading(): HeadingState {
  return React.useSyncExternalStore(
    subscribe,
    () => state,
    () => OFF,
  );
}
