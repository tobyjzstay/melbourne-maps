import maplibregl from "maplibre-gl";
import React from "react";

/** Calls `onUserMove` when the USER moves the camera, so whatever is following can let go instead of
 *  fighting them.
 *
 *  TWO signals, because one is not enough. `movestart` carries an `originalEvent` for a gesture and
 *  nothing for our own animations, which is the test the follows used to rely on by itself — but
 *  measured against the real thing, a WHEEL or trackpad-pinch zoom moves the camera and arrives bare
 *  (zoom 16 → 16.5, no originalEvent), so it slipped through and the camera kept snapping back while
 *  the user was trying to zoom. A drag, a double-click zoom, a keyboard pan and a keyboard zoom all
 *  arrive with their gesture attached. Hence the raw `wheel` as well, on the container MapLibre itself
 *  listens to — which covers a trackpad pinch too, since that is a ctrl+wheel.
 *
 *  `onUserMove` must be stable, or these listeners are torn down and rebuilt every render. */
export function useUserCameraMove(
  map: maplibregl.Map | null,
  onUserMove: () => void,
) {
  React.useEffect(() => {
    if (!map) return;
    const onMoveStart = (event: { originalEvent?: unknown }) => {
      if (event.originalEvent) onUserMove();
    };
    const onWheel = () => onUserMove();
    const container = map.getCanvasContainer();
    map.on("movestart", onMoveStart);
    container.addEventListener("wheel", onWheel, { passive: true });
    return () => {
      map.off("movestart", onMoveStart);
      container.removeEventListener("wheel", onWheel);
    };
  }, [map, onUserMove]);
}
