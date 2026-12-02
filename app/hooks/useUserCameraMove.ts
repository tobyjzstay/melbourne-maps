import maplibregl from "maplibre-gl";
import React from "react";

/** Calls `onUserMove` when the user moves the camera, so whatever is following can let go.
 *
 *  Two signals: `movestart` carries an `originalEvent` for a gesture and nothing for our own
 *  animations, but a wheel or trackpad-pinch zoom arrives bare (zoom 16 → 16.5, no originalEvent), so
 *  the camera kept snapping back mid-zoom. Hence the raw `wheel` on MapLibre's container too (a pinch
 *  is a ctrl+wheel).
 *
 *  `onUserMove` must be stable, or these listeners are rebuilt every render. */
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
