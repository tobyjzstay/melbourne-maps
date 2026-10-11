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

/** Tilt the map where you are, and put it back.
 *
 *  THE ONE CONTROL THAT IS ALWAYS THERE. The other two ways into 3D live inside something — the locate
 *  button's compass only exists while the camera is on your own dot, and the panel's Focus button only
 *  while a vehicle is open — so leaving either kept the angle with nothing on screen able to undo it.
 *  This answers for the map itself, so it is shown unconditionally rather than only when the map is
 *  askew: it is a way IN as well as a way out, and a control that only appears once you are already
 *  tilted cannot be the way in.
 *
 *  GOING FLAT ALSO FACES NORTH, which is the same rule the locate and Focus buttons follow: 2D means
 *  square, and flat-but-still-turned is a state with no control of its own. Going the other way leaves
 *  the bearing alone — tilting is not a request to turn.
 *
 *  IN A JOINT FRAME IT TURNS INSTEAD OF TILTING. With a vehicle open and the location follow armed the
 *  camera is a two-point fit of you and the vehicle, and pitching that is meaningless — the question is
 *  where the two are relative to each other, and an angle only foreshortens the answer. So the press
 *  spends itself on the one thing that does help: swinging the frame between north-up and the vehicle's
 *  own direction of travel. Same button, same single press, the useful meaning for the camera in front
 *  of it. The pairing is left alone; the locate button is what joins and leaves it.
 *
 *  AND IT PIVOTS ABOUT THE SCREEN, not about `map.getCenter()`. Pitch and bearing both turn the world
 *  around the transform's centre, and this app leaves fitBounds padding on the transform (see the note
 *  in useVehicleFollow), so that centre is NOT the point the user is looking at — it is wherever the
 *  last route fit left it. Flattening therefore swung the map bodily sideways, by an amount that
 *  depended on the bearing being undone and on what had been fitted before, which is why it looked
 *  intermittent. Anchoring a screen point instead sidesteps padding altogether: `unproject` asks the
 *  real geometry where that pixel is, and `around` pins it there for every frame of the ease.
 *
 *  A NEEDLE, NOT A COMPASS ROSE: the locate button already shows a `Compass` for its own heading-up
 *  state, and two compasses a few pixels apart meaning different things is worse than two shapes.
 *
 *  THE NEEDLE ALSO CARRIES THE ANGLE, by lying down with the map rather than by turning into a second
 *  icon. It is the same arrow throughout, under the same transform the camera is applying to the world:
 *  turned within its own plane by the bearing, then that plane laid back. So the control reads as a
 *  small model of the map.
 *
 *  THE LEAN IS A BOOLEAN, not the live pitch. The button answers one question — is the map flat or is
 *  it angled — and an arrow part-way down would imply a continuum the control cannot express. The
 *  bearing does track continuously, because that one IS a continuum the user is dragging.
 */
/** One duration for the camera and for the icon that models it, so the arrow finishes lying down exactly
 *  as the map does. MapLibre's own default is this; `resetNorthPitch` used 1000ms, which is what made
 *  the old flatten feel like a separate, slower gesture from the tilt. */
const TOGGLE_MS = 500;

/** The ground point under the middle of the band the panels leave clear — the thing the user would say
 *  they are looking at, and so the thing that must not move. Falls back to the canvas centre when
 *  nothing is docked, since getFitOffset is then [0, 0]. */
function anchor(map: maplibregl.Map) {
  const canvas = map.getCanvas();
  const [offsetX, offsetY] = getFitOffset();
  return map.unproject([
    canvas.clientWidth / 2 + offsetX,
    canvas.clientHeight / 2 + offsetY,
  ]);
}

export function CompassFab() {
  const { map } = React.useContext(MapContext);
  const { selected } = React.useContext(SelectedContext);
  const { following, status } = useLocation();
  const { facingVehicle, tilted } = useCameraIntent();
  // The camera is framing you AND a vehicle — see the note above.
  const joined = !!selected?.vehicle && following && status === "tracking";
  // Whole degrees. The camera reports fractions all through an ease, and a state write per frame would
  // re-render this button sixty times a second to turn an icon by a tenth of a degree.
  const [bearing, setBearing] = React.useState(0);
  // How long a press's answer is protected from being read back off the camera — see syncTilt, which is
  // where the subtlety is.
  const settleAt = React.useRef(0);

  React.useEffect(() => {
    if (!map) return;
    // `move` rather than `rotate`: it covers every path that can turn the map — dragging, keyboard, and
    // the programmatic eases the locate button and the vehicle follow issue — and the rounding above
    // makes the frames that change nothing free.
    const syncBearing = () => setBearing(Math.round(map.getBearing()));
    /** THE TILT IS READ BACK ONLY WHEN THE CAMERA HAS STOPPED.
     *
     *  Mid-animation the pitch is the angle being slid THROUGH, not an answer about anything, and the
     *  vehicle follow re-commands the camera with a 1000ms ease — twice this button's own. Reading it
     *  per frame therefore flattened nothing: the press asked for flat, the follow took over the
     *  animation, and 500ms later a frame still showing ~20° was adopted as "tilted", which put the
     *  follow's next pass straight back to a full tilt. Waiting for `moveend` reads the angle the camera
     *  actually came to rest at, whichever caller got the last word.
     *
     *  The window is still needed for ONE moveend: easeTo fires one as it cancels whatever was in
     *  flight, mid-angle, which would undo the press that just cancelled it. */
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
      // Same size and surface as the locate button it sits above: these are peers on one rail, and a
      // smaller secondary control would just be a smaller tap target over a busy map.
      className="pointer-events-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-ptv-black-10 text-text shadow-2xl transition active:bg-hover"
      disabled={!map}
      onClick={() => {
        if (!map) return;
        // AGAINST THE LAST ANSWER, not against the live pitch. A second press during the ease used to
        // read a pitch still somewhere above zero, conclude the map was "tilted", and ask for flat a
        // second time — so double-pressing out of 3D left you stuck in 2D instead of returning. Taking
        // the state the button is currently showing makes every press reverse the one before it, which
        // is what a toggle has to do. easeTo cancels whatever is in flight, so the camera turns around
        // from wherever it had got to.
        // Rotation, not tilt — see the note above. No easeTo of our own: the pair is re-framed on every
        // poll anyway and the follow owns that camera, so it takes the turn on its next pass rather than
        // two callers easing the same map past each other.
        if (joined) {
          setFacingVehicle(!facingVehicle);
          return;
        }
        const next = !tilted;
        setMapTilted(next);
        settleAt.current = performance.now() + TOGGLE_MS;
        // WHERE YOU ARE, not where anything else is: no centre and no zoom, so the only thing that
        // changes is the angle. One easeTo rather than two, so bearing and pitch go back together and
        // the map cannot arrive flat-but-turned on the way through.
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
      {/* TWO ELEMENTS, ONE TRANSFORM. Nesting composes exactly as one `perspective() rotateX() rotate()`
          string would — the inner turn happens in the outer plane, before that plane is laid back — but
          it lets the lean animate while the bearing does not. On one element a transition would have to
          cover both, and the needle would swing lazily behind a drag instead of tracking it.

          `rotateX` on its own is a vertical squash, the same silhouette as scaleY and no sense of depth.
          The perspective is what foreshortens it, so the near edge spreads and the far edge narrows and
          the arrow reads as lying down rather than flattened. It is short — a little over twice the 24px
          icon — because a weak perspective on something this small is indistinguishable from none. */}
      <span
        className="flex transition-transform"
        style={{
          transform: `perspective(56px) rotateX(${tilted ? VEHICLES.threeDPitch : 0}deg)`,
          transitionDuration: `${TOGGLE_MS}ms`,
        }}
      >
        <Navigation2
          className="size-6"
          // Counter-rotated, so the needle keeps pointing at true north while the map turns under it.
          style={{ transform: `rotate(${-bearing}deg)` }}
        />
      </span>
    </button>
  );
}
