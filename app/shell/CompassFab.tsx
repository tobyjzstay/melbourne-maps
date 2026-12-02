import { Navigation2 } from "lucide-react";
import type maplibregl from "maplibre-gl";
import React from "react";
import { VEHICLES } from "../constants";
import { useLocation } from "../hooks/useGeolocation";
import { getFitOffset } from "../hooks/useLayoutMode";
import {
  setFacingVehicle,
  setMapTilted,
  useCameraIntent,
} from "../hooks/useCameraIntent";
import { MapContext, SelectedContext } from "../map/maps";

/** One duration for the camera and the icon that models it, so the arrow lies down exactly as the map
 *  does. MapLibre's default; `resetNorthPitch`'s 1000ms made flattening feel like a separate gesture. */
const TOGGLE_MS = 500;

/** The ground point under the middle of the band the panels leave clear: what the user is looking at,
 *  so what must not move. The canvas centre when nothing is docked (getFitOffset is then [0, 0]). */
function anchor(map: maplibregl.Map) {
  const canvas = map.getCanvas();
  const [offsetX, offsetY] = getFitOffset();
  return map.unproject([
    canvas.clientWidth / 2 + offsetX,
    canvas.clientHeight / 2 + offsetY,
  ]);
}

/** Tilt the map where you are, and put it back. Always shown: the other ways into 3D (the locate
 *  compass, the panel's Focus button) vanish when you leave them, so this is a way in as well as out.
 *
 *  Going flat also faces north (flat-but-turned has no control of its own); tilting leaves the bearing.
 *  In a joint frame (vehicle open, location follow armed) pitch is meaningless, so a press swings the
 *  frame between north-up and the vehicle's direction of travel instead.
 *
 *  It pivots about the screen point, not `map.getCenter()`: fitBounds padding stays on the transform
 *  (see useVehicleFollow), so the centre is wherever the last fit left it, and flattening swung the map
 *  sideways. `unproject` + `around` pins the real pixel for every frame.
 *
 *  A needle, not a compass rose, since the locate button already shows a `Compass`. It lies down with the
 *  map (a boolean lean: flat or angled) and turns with the bearing, as a small model of the map. */
export function CompassFab() {
  const { map } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { following, status } = useLocation();
  const { facingVehicle, tilted } = useCameraIntent();
  // The camera is framing you and a vehicle (see the note above).
  const joined = !!selected?.vehicle && following && status === "tracking";
  // Whole degrees, or every ease frame would re-render this to turn the icon a tenth of a degree.
  const [bearing, setBearing] = React.useState(0);
  // Until when a press's answer is protected from being read back off the camera (see syncTilt).
  const settleAt = React.useRef(0);

  React.useEffect(() => {
    if (!map) return;
    // `move`, not `rotate`: it covers dragging, keyboard and the locate/vehicle-follow eases. The rounding
    // makes no-op frames free.
    const syncBearing = () => setBearing(Math.round(map.getBearing()));
    /** Read back only on `moveend`: mid-ease the pitch is an angle slid through, and the vehicle follow
     *  re-commands the camera with a 1000ms ease. Read per frame, a ~20° frame 500ms after a flatten was
     *  adopted as "tilted" and the follow tilted straight back.
     *
     *  The settle window covers the one moveend easeTo fires as it cancels the ease in flight, mid-angle. */
    const syncTilt = () => {
      if (performance.now() < settleAt.current) return;
      setMapTilted(map.getPitch() > 0);
    };
    syncBearing();
    syncTilt();
    map.on("move", syncBearing);
    map.on("moveend", syncTilt);
    return () => {
      map.off("move", syncBearing);
      map.off("moveend", syncTilt);
    };
  }, [map]);

  const label = joined
    ? facingVehicle
      ? "Face the frame north"
      : "Face the frame along the vehicle"
    : tilted
      ? "Flatten the map"
      : "Tilt the map";
  return (
    <button
      aria-label={label}
      aria-pressed={joined ? facingVehicle : tilted}
      // Same size as the locate button: peers on one rail, and smaller would just be a smaller tap target.
      className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      disabled={!map}
      onClick={() => {
        if (!map) return;
        // Rotation, not tilt (see the note above). No easeTo of our own: the follow owns this camera and
        // re-frames the pair every poll, so it takes the turn on its next pass.
        if (joined) {
          setFacingVehicle(!facingVehicle);
          return;
        }
        // Against the last answer, not the live pitch: a second press mid-ease read a pitch above zero and
        // flattened again, so double-pressing out of 3D stuck in 2D. easeTo turns around from mid-flight.
        const next = !tilted;
        setMapTilted(next);
        settleAt.current = performance.now() + TOGGLE_MS;
        // No centre or zoom, so only the angle changes. One easeTo so bearing and pitch go back together and
        // the map never passes through flat-but-turned.
        const around = anchor(map);
        map.easeTo(
          next
            ? { pitch: VEHICLES.threeDPitch, around, duration: TOGGLE_MS }
            : { bearing: 0, pitch: 0, around, duration: TOGGLE_MS },
        );
      }}
      title={label}
      type="button"
    >
      {/* Two nested elements compose like one `perspective() rotateX() rotate()`, but let the lean animate
      while the bearing tracks a drag without lag. The perspective is what makes rotateX read as lying down
      rather than a squash; it is short (a little over twice the 24px icon) because a weak one is invisible
      at this size. */}
      <span
        className="flex transition-transform"
        style={{
          transform: `perspective(56px) rotateX(${tilted ? VEHICLES.threeDPitch : 0}deg)`,
          transitionDuration: `${TOGGLE_MS}ms`,
        }}
      >
        <Navigation2
          className="size-6"
          // Counter-rotated, so the needle points at true north as the map turns.
          style={{ transform: `rotate(${-bearing}deg)` }}
        />
      </span>
    </button>
  );
}
