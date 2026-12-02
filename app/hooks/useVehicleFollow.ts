import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { VEHICLES } from "../constants";
import { easeInOutQuad } from "../lib/ease";
import { haversine, zoomToFitSpan } from "../lib/geo";
import { useUserCameraMove } from "./useUserCameraMove";
import type { Selected } from "../map/maps";
import { useLocation } from "./useGeolocation";
import { setFacingVehicle, useCameraIntent } from "./useCameraIntent";
import { ghostKey } from "./useVehicles";
import {
  focusZoom,
  getFitOffset,
  getFitPadding,
  hasMapRoom,
  useSheetHeight,
} from "./useLayoutMode";

// How far a pair fit's zoom must differ from the current one before we act. Both endpoints move every
// second, and re-fitting to three decimals left the map breathing in and out; a fifth of a level is under
// 15% scale.
const ZOOM_SLACK = 0.2;

// Follow a selected vehicle: while `autoFocus` is on, keep the map centred on its live position from
// `vehicleMap` (`selected.vehicle` is the selection-time snapshot). A new session (a new selection, or the
// Focus button re-arming) zooms in; later polls just pan. A user pan/zoom turns follow off.
//
// When the user's own location is also followed (a deliberate locate tap while a vehicle is focused), this
// frames the two together. One owner on purpose: two follow effects each re-centring on their own target
// flicked the map between them indefinitely. UserLocation stands down.
export function useVehicleFollow({
  map,
  selected,
  autoFocus,
  setAutoFocus,
  vehicleMap,
}: {
  autoFocus: boolean;
  map: maplibregl.Map | null;
  selected: Selected;
  setAutoFocus: React.Dispatch<React.SetStateAction<boolean>>;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
}) {
  /** Read here, decided by CompassFab alone. A tilted camera looks along the vehicle's heading.
   *
   *  The pitch is still passed on every command: an easeTo that omits `pitch` holds the current one, so
   *  the per-poll re-centres would freeze the map half-tilted wherever the toggle's own animation had
   *  reached. */
  const { facingVehicle, tilted } = useCameraIntent();
  // The zoom is re-used by every re-centre so one can't undo the zoom-in (see below).
  const session = React.useRef<{
    /** Whether the last command turned the pair frame along the vehicle; transition-only, like
     *  `tilted`. */
    facing: boolean;
    focused: boolean;
    /** `performance.now()` the opening zoom-in is due to finish; see `settling`. */
    focusUntil: number;
    /** The last issued command; see `commanded`. */
    last: { lat: number; lon: number; zoom: number } | null;
    sel: Selected | null;
    /** Whether the last command was tilted, so going flat levels the map once rather than forcing north on
     *  every re-centre and fighting a rotation set by hand. */
    tilted: boolean;
    zoom: number;
  }>({
    sel: null,
    focused: false,
    focusUntil: 0,
    last: null,
    tilted: false,
    facing: false,
    zoom: 0,
  });

  /** Whether the opening focus gesture is still in flight. A re-centre during it cancels it and eases
   *  somewhere slightly different: the stutter on a predicted vehicle, whose placement is recomputed to
   *  `now` each snapshot, so the pin response really does carry it a few metres on. Not worth interrupting
   *  a 700ms gesture for. Only the opening gesture is protected. */
  const settling = () => performance.now() < session.current.focusUntil;

  /** Positions arrive rounded to COORD_DP (6dp), so an unchanged vehicle gives identical numbers and this
   *  is an equality test.
   *
   *  The effect re-runs far more often than the vehicle moves (`vehicleMap` is a fresh Map every poll;
   *  `sheetHeight`/`fix` republish on their own), and re-commanding cancels the animation in flight. That
   *  was the "double zoom": selecting measured one 1066ms camera move where the zoom-in asks for 700ms,
   *  because a second easeTo landed ~80ms in. */
  const commanded = (
    lat: number,
    lon: number,
    zoom: number,
    tilted: boolean,
  ) => {
    const last = session.current.last;
    return (
      !!last &&
      last.lat === lat &&
      last.lon === lon &&
      last.zoom === zoom &&
      session.current.tilted === tilted
    );
  };

  // Re-centre when the sheet settles at a new snap (e.g. dragged from half to peek). getFitOffset caps it
  // at the mid height, so full is a no-op.
  const sheetHeight = useSheetHeight();
  // `fix` is a fresh object per update, so the pair re-frames as the user moves.
  const { fix, following } = useLocation();

  React.useEffect(() => {
    if (!map || !selected.vehicle || !autoFocus) {
      // Unfocused, so re-arming counts as a fresh session; `last` goes too, so it may command the same
      // camera.
      session.current.focused = false;
      session.current.focusUntil = 0;
      session.current.last = null;
      // The pair's rotation belongs to the selection, so it goes. The tilt is the map's (see
      // useCameraIntent) and stays, and so does the camera: closing a panel isn't asking the map to
      // rearrange itself.
      if (facingVehicle) setFacingVehicle(false);
      session.current.facing = false;
      return;
    }
    const v = selected.vehicle;
    const id = v.vehicle?.id ?? v.trip?.tripId ?? "";
    // A ghost is keyed under ghostKey: with no fleet number `id` is its trip id, so a bare lookup missed
    // every ghost and followed the click-time position (and bearing) for the whole session. Ghosts are
    // most of the tram fleet at a quiet hour.
    const live = vehicleMap.get(id) ?? vehicleMap.get(ghostKey(id));
    const pos = (live ?? v).position;
    if (pos?.latitude == null || pos?.longitude == null) return;
    // A new selection or a re-arm zooms in; otherwise just re-centre.
    const zoomIn = session.current.sel !== selected || !session.current.focused;
    const duration = zoomIn ? 700 : VEHICLES.animationMs;

    // Both armed: centre between them at whatever zoom shows both, capped at focusZoom(). Worked out here
    // rather than with map.cameraForBounds, which adds the transform's current padding to yours (see
    // cameraForBoxAndBearing in maplibre-gl), and fitting a route leaves padding there: a 1500m pair
    // framed at zoom 14.46 where 15 fitted. `offset: getFitOffset()` as on the single-vehicle path, so
    // both agree about the clear area.
    if (following && fix) {
      const centre = {
        latitude: (fix.lat + pos.latitude) / 2,
        longitude: (fix.lon + pos.longitude) / 2,
      };
      const { top, bottom, left, right } = getFitPadding();
      const canvas = map.getCanvas();
      // CSS px.
      const availableX = Math.max(1, canvas.clientWidth - left - right);
      const availableY = Math.max(1, canvas.clientHeight - top - bottom);
      // Per axis, so the tighter decides: a north-south pair is bounded by the band's height, east-west by
      // its width (which the side panels make much the narrower).
      const spanX = haversine(
        { latitude: centre.latitude, longitude: fix.lon },
        { latitude: centre.latitude, longitude: pos.longitude },
      );
      const spanY = haversine(
        { latitude: fix.lat, longitude: centre.longitude },
        { latitude: pos.latitude, longitude: centre.longitude },
      );
      // zoomToFitSpan is Infinity for an axis with no span, so a level axis never binds and two coincident
      // points leave the cap to decide. focusZoom() matches a single focus, so a pair fit only ever comes
      // out smaller.
      const needed = Math.min(
        focusZoom(),
        zoomToFitSpan(spanX, availableX, centre.latitude),
        zoomToFitSpan(spanY, availableY, centre.latitude),
      );
      const zoom =
        zoomIn || Math.abs(needed - session.current.zoom) > ZOOM_SLACK
          ? needed
          : session.current.zoom;
      void sheetHeight; // dependency only: re-frame when the sheet settles at a new snap
      if (!zoomIn && !hasMapRoom()) return;
      // See `commanded`. Checked before the session is written, so the guard keeps the command on screen.
      if (
        !zoomIn &&
        commanded(centre.latitude, centre.longitude, zoom, tilted) &&
        session.current.facing === facingVehicle
      )
        return;
      // See `settling`. A press of either kind is exempt: swallowing it would leave the button pressed and
      // the camera unmoved.
      if (
        !zoomIn &&
        session.current.tilted === tilted &&
        session.current.facing === facingVehicle &&
        settling()
      )
        return;
      // The pair frame turns but doesn't tilt: an angle only foreshortens where two points are relative to
      // each other. So the toggle rotates between north-up and the vehicle's heading here. Levelling is a
      // transition, so a hand-turn survives a poll.
      const pairFacing = facingVehicle
        ? pos.bearing != null
          ? { bearing: pos.bearing }
          : {}
        : session.current.facing
          ? { bearing: 0 }
          : {};
      session.current = {
        sel: selected,
        focused: true,
        // Recorded but not applied here, so the return to the single-vehicle path knows whether it is
        // going flat.
        tilted,
        facing: facingVehicle,
        focusUntil: zoomIn
          ? performance.now() + duration
          : session.current.focusUntil,
        zoom,
        last: { lat: centre.latitude, lon: centre.longitude, zoom },
      };
      map.easeTo({
        center: [centre.longitude, centre.latitude],
        zoom,
        ...pairFacing,
        offset: getFitOffset(),
        duration,
        easing: easeInOutQuad,
      });
      return;
    }

    // Captured at session start and passed on every re-centre: omitting `zoom` freezes the camera at its
    // current zoom, so a re-centre mid-zoom-in (on mobile the sheet publishes a new mid height a frame
    // after selection) would cancel the zoom-in.
    const targetZoom = zoomIn
      ? Math.max(map.getZoom() ?? 0, focusZoom())
      : session.current.zoom;
    void sheetHeight; // dependency only: re-centre when the snap height settles
    // See `commanded`. Never skips the opening zoom-in, which must run even when the camera is already
    // there.
    if (!zoomIn && commanded(pos.latitude, pos.longitude, targetZoom, tilted)) {
      session.current = {
        ...session.current,
        sel: selected,
        focused: true,
        zoom: targetZoom,
      };
      return;
    }
    // See `settling`. The session is left untouched so the next re-centre measures against the command on
    // screen. A tilt change is exempt.
    if (!zoomIn && session.current.tilted === tilted && settling()) return;
    // Not paired any more, so the heading comes with the tilt. Cleared, or re-joining would open already
    // turned with the toggle offering to turn it back.
    if (facingVehicle) setFacingVehicle(false);
    // `pos.bearing` is reported for trains and buses and derived for trams (see deriveBearings); left
    // alone rather than snapped north when there is none. Levelling is a transition, so a hand-turn
    // survives a poll.
    const goingFlat = !tilted && session.current.tilted;
    const facing = tilted
      ? pos.bearing != null
        ? { bearing: pos.bearing }
        : {}
      : goingFlat
        ? { bearing: 0 }
        : {};
    session.current = {
      sel: selected,
      focused: true,
      focusUntil: zoomIn
        ? performance.now() + duration
        : session.current.focusUntil,
      tilted,
      facing: false,
      zoom: targetZoom,
      last: { lat: pos.latitude, lon: pos.longitude, zoom: targetZoom },
    };
    // Nothing to re-centre into: on a landscape phone the sheet covers all but ~30px, and the offset would
    // put the vehicle under it. The session above is still updated, so dragging the sheet down re-centres.
    if (!hasMapRoom()) return;
    // The same duration (VEHICLES.animationMs) and easing (easeInOutQuad) as the marker's glide, so the
    // marker stays pinned to the focus point instead of drifting off and snapping back.
    map.easeTo({
      center: [pos.longitude, pos.latitude],
      zoom: targetZoom,
      pitch: tilted ? VEHICLES.threeDPitch : 0,
      ...facing,
      offset: getFitOffset(),
      duration,
      easing: easeInOutQuad,
    });
  }, [
    map,
    selected,
    autoFocus,
    vehicleMap,
    sheetHeight,
    fix,
    following,
    tilted,
    facingVehicle,
  ]);

  // Only for a vehicle: panning a static stop/route shouldn't stop its list auto-scroll. Our own camera
  // moves aren't user moves (see useUserCameraMove).
  const followingVehicle = React.useRef(false);
  React.useEffect(() => {
    followingVehicle.current = !!selected.vehicle;
  }, [selected]);
  const release = React.useCallback(() => {
    if (followingVehicle.current) setAutoFocus(false);
  }, [setAutoFocus]);
  useUserCameraMove(map, release);
}
