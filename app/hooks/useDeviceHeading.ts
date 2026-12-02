import React from "react";

/** Which way the device is facing: one orientation session for the whole app.
 *
 *  Module-level because the browser resource is a singleton and on iOS permission-gated, so the control
 *  that arms it and the camera that reads it share one session. Nothing runs until startHeading(), so a
 *  user who never asks for heading-up never sees a motion-permission prompt.
 *
 *  This is the compass (where the phone points), not the GPS course, which would say nothing until the
 *  user walked.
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

/** Degrees. Every compass event differs by a fraction of a degree and each published change is a camera
 *  move, so without a floor the map wobbles in a still hand. A phone magnetometer is worth a few
 *  degrees at best, so below 5° a "change" is noise. */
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
      // Throws when not called from a user gesture.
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
