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

// How much the zoom a pair fit asks for has to differ from the one in use before we act on it. Both
// endpoints move every second — the tram interpolates along its leg, the fix updates — and re-fitting to
// three decimal places every time leaves the map breathing in and out. A fifth of a zoom level is under
// a 15% change in scale, so the pair stays framed while the camera holds still.
const ZOOM_SLACK = 0.2;

// Follow a selected vehicle. While `autoFocus` is on, keep the map centred on the vehicle's LIVE
// position each poll — read fresh from `vehicleMap`, since `selected.vehicle` is only the snapshot from
// selection time. Starting a focus session (a new selection, or the Focus button re-arming follow) also
// zooms in like the old one-shot focus; later polls just pan. A user pan/zoom of the map turns follow
// off so it never fights the user; the Focus button re-arms it.
//
// AND WHEN THE USER'S OWN LOCATION IS ALSO BEING FOLLOWED, this frames the two of them together rather
// than either one alone. That is not a nicety: there used to be two follow effects, each certain it
// owned the camera — this one re-centring on the vehicle every poll, UserLocation's re-centring on the
// fix every second — so with both armed the map flicked between them indefinitely. One owner now; the
// other stands down (see UserLocation).
//
// Both being armed at once takes a deliberate tap of the locate button while a vehicle is focused.
// Selecting a vehicle does not put the user in that state — it takes the camera like any other
// selection (see maps.tsx) — so this branch only runs when they asked for it.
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
  /** WHETHER THE MAP IS TILTED, which this hook reads but never decides. CompassFab is the only control
   *  (the Focus button used to be a second one, and two controls for one angle meant each could undo the
   *  other). What it buys the follow is the vehicle's HEADING: a tilted camera looks along the vehicle's
   *  own direction of travel, which only makes sense once there is an angle to look along.
   *
   *  The pitch is still passed on every command. Not to set it — the toggle has already asked for it —
   *  but because an easeTo that omits `pitch` holds the camera's current one, and the per-poll
   *  re-centres would otherwise freeze the map half-tilted at whatever angle the toggle's own animation
   *  had reached when this cancelled it. Both callers aim at the same target, so whichever lands wins
   *  the same camera. */
  const { facingVehicle, tilted } = useCameraIntent();
  // Which selection we're following, whether this session has already zoomed in, and the zoom it settled
  // on (re-used by every re-centre so one can't undo the zoom-in — see below).
  const session = React.useRef<{
    /** Whether the command last issued turned the PAIR frame along the vehicle — same transition-only
     *  rule as `tilted`, for the rotation the toggle does while paired. See the pair branch. */
    facing: boolean;
    focused: boolean;
    /** `performance.now()` the opening zoom-in is due to finish. Re-centres are held off until then —
     *  see `settling`. */
    focusUntil: number;
    /** The camera command this session last ISSUED. A re-run that would repeat it exactly is a
     *  redundant focus and must not touch the camera — see `commanded` below. */
    last: { lat: number; lon: number; zoom: number } | null;
    sel: Selected | null;
    /** Whether the command last issued was tilted — so going flat can level the map once, rather than
     *  forcing north on every per-poll re-centre and fighting a rotation the user set by hand. */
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

  /** Is the opening focus gesture still in flight?
   *
   *  A re-centre during it CANCELS it and eases somewhere slightly different, which is the stutter you
   *  see on a vehicle drawn from a PREDICTION. Those placements are recomputed to `now` on every
   *  snapshot, so the pin response that selecting triggers legitimately carries the vehicle a few metres
   *  further along its shape — `commanded` cannot suppress it, and should not: the position really did
   *  change. It is simply not worth interrupting a 700ms gesture for, when the next poll re-centres
   *  anyway. A vehicle covers single-figure metres in that window.
   *
   *  Only the OPENING gesture is protected. Once it has landed, every poll re-centres as before. */
  const settling = () => performance.now() < session.current.focusUntil;

  /** Has the camera already been sent exactly here? Positions arrive rounded to COORD_DP (6dp), so an
   *  unchanged vehicle gives bit-identical numbers and this is an equality test, not a tolerance.
   *
   *  THE EFFECT RE-RUNS FAR MORE OFTEN THAN THE VEHICLE MOVES. `vehicleMap` is a fresh Map every poll
   *  and `sheetHeight`/`fix` republish on their own schedules, so a re-run says "something re-rendered",
   *  not "the vehicle is somewhere new". Re-commanding then CANCELS the animation in flight and starts
   *  another: selecting a vehicle measured as one continuous 1066ms camera move where the zoom-in asks
   *  for 700ms, because a second easeTo landed ~80ms in and ran its own full VEHICLES.animationMs. That
   *  is the "double zoom" — not two gestures, one gesture interrupted and replaced.
   *
   *  A real position update still re-centres: different numbers, so this returns false. */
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

  // The sheet's CURRENT settled snap height — re-centre (below) when it changes (the sheet settles to a
  // new snap, e.g. dragged from half to peek), so the followed vehicle re-fits the map now visible above
  // it. getFitOffset reads this (capped at the mid height, so full is a no-op — see getFitPadding).
  const sheetHeight = useSheetHeight();
  // The user's own position, when they have asked to be followed too. `fix` is a fresh object per
  // update, so this effect re-frames as they move, the same way it re-frames as the vehicle moves.
  const { fix, following } = useLocation();

  React.useEffect(() => {
    if (!map || !selected.vehicle || !autoFocus) {
      // Not following → mark unfocused so re-arming (autoFocus back on) counts as a fresh session.
      // `last` goes too: re-arming must be free to command the same camera position again.
      session.current.focused = false;
      session.current.focusUntil = 0;
      session.current.last = null;
      // The pair's rotation goes, because the pairing has: it is the one intent here that belongs to a
      // selection rather than to the map. The TILT stays — it is the map's, and outlives any selection
      // (see useCameraIntent) — and so does the camera, because moving it on the way out is the map
      // rearranging itself in response to a close, which is not what closing a panel asks for.
      if (facingVehicle) setFacingVehicle(false);
      session.current.facing = false;
      return;
    }
    const v = selected.vehicle;
    const id = v.vehicle?.id ?? v.trip?.tripId ?? "";
    // A GHOST IS KEYED UNDER ghostKey, NOT ITS BARE TRIP ID. It has no fleet number, so `id` above
    // falls through to the trip id — which is not what useVehicles filed it under, so this lookup
    // missed for every ghost and fell back to `v`: the selection as it was at the moment it was
    // CLICKED. The camera then followed a frozen position for the rest of the session, and with it a
    // frozen bearing, so tilting looked along where the vehicle had been rather than where it is.
    // Ghosts are most of the tram fleet at a quiet hour, which is how this hid.
    const live = vehicleMap.get(id) ?? vehicleMap.get(ghostKey(id));
    const pos = (live ?? v).position;
    if (pos?.latitude == null || pos?.longitude == null) return;
    // Zoom in when the session starts (new selection or just re-armed); otherwise just re-centre.
    const zoomIn = session.current.sel !== selected || !session.current.focused;
    const duration = zoomIn ? 700 : VEHICLES.animationMs;

    // BOTH armed: frame the pair, centred between them at whatever zoom shows both — capped at
    // MAX_ZOOM, free to come out smaller.
    //
    // Worked out here rather than handed to map.cameraForBounds, which ADDS the map's current transform
    // padding to whatever padding you pass it (see cameraForBoxAndBearing in maplibre-gl) — and this app
    // leaves padding on the transform every time it fits a route, which selecting a vehicle does. The
    // pair therefore came out about 1.4x further back than asked for, by an amount that depended on
    // what had been fitted before it: measured, a 1500m pair framed at zoom 14.46 where 15 would have
    // fitted, and a 110m pair at 15.41 where it should have hit the 16 cap. The camera moves with
    // `offset: getFitOffset()` exactly as the single-vehicle path below does, so the two agree about
    // where the clear area is.
    if (following && fix) {
      const centre = {
        latitude: (fix.lat + pos.latitude) / 2,
        longitude: (fix.lon + pos.longitude) / 2,
      };
      const { top, bottom, left, right } = getFitPadding();
      const canvas = map.getCanvas();
      // The band the panels leave clear, in CSS px — the box the pair has to sit inside.
      const availableX = Math.max(1, canvas.clientWidth - left - right);
      const availableY = Math.max(1, canvas.clientHeight - top - bottom);
      // Each axis separately, so the tighter one decides — a north-south pair is bounded by the band's
      // height, an east-west one by its width (which the side panels make much the narrower).
      const spanX = haversine(
        { latitude: centre.latitude, longitude: fix.lon },
        { latitude: centre.latitude, longitude: pos.longitude },
      );
      const spanY = haversine(
        { latitude: fix.lat, longitude: centre.longitude },
        { latitude: pos.latitude, longitude: centre.longitude },
      );
      // zoomToFitSpan is Infinity for an axis with no span, so an axis the two are level on never
      // binds; both being zero leaves the cap to decide, which is right — there is nothing to fit.
      // focusZoom() is the same figure a single focus uses, so following a vehicle looks the same
      // whether or not the dot is in the picture; a pair fit is free to come out SMALLER, which is the
      // point of fitting.
      const needed = Math.min(
        focusZoom(),
        zoomToFitSpan(spanX, availableX, centre.latitude),
        zoomToFitSpan(spanY, availableY, centre.latitude),
      );
      const zoom =
        zoomIn || Math.abs(needed - session.current.zoom) > ZOOM_SLACK
          ? needed
          : session.current.zoom;
      void sheetHeight; // dependency-only: re-frame when the sheet settles at a new snap
      if (!zoomIn && !hasMapRoom()) return;
      // Nothing has moved — see `commanded`. Checked before the session is written so the guard still
      // holds the command that is actually on screen.
      if (
        !zoomIn &&
        commanded(centre.latitude, centre.longitude, zoom, tilted) &&
        session.current.facing === facingVehicle
      )
        return;
      // The opening gesture is still running — see `settling`. A press is exempt, either kind: swallowing
      // it would leave the button pressed and the camera unmoved.
      if (
        !zoomIn &&
        session.current.tilted === tilted &&
        session.current.facing === facingVehicle &&
        settling()
      )
        return;
      // THE PAIR FRAME TURNS BUT DOES NOT TILT. Pitching a two-point fit is meaningless — the question
      // is "where are these two relative to each other", and an angle only foreshortens the answer — so
      // the toggle spends itself on rotation here instead, between north-up and along the vehicle's own
      // heading. Levelling is a transition, as everywhere else, so a hand-turn survives a poll.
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
        // Recorded but NOT applied on this path: tilting a two-point fit is the wrong camera for the
        // question. Kept in step so the transition back to the single-vehicle path still knows whether
        // it is going flat.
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

    // The session's target zoom, captured once at start and re-used by every re-centre. Crucially the
    // re-centre still passes `zoom: targetZoom` rather than omitting it — omitting freezes the camera at
    // its CURRENT zoom, so a re-centre firing mid-zoom-in (on mobile the sheet publishes a new mid height
    // a frame after selection, re-running this effect) would cancel the zoom, leaving the vehicle merely
    // centred at the old zoom. Passing the same target keeps the zoom-in going / holds it steady.
    const targetZoom = zoomIn
      ? Math.max(map.getZoom() ?? 0, focusZoom())
      : session.current.zoom;
    void sheetHeight; // dependency-only: re-centre (keeping the session zoom) when the snap height settles
    // Nothing has moved — see `commanded`. Never skips the session-opening zoom-in, which must run even
    // when the camera happens to be sitting where it is going.
    if (!zoomIn && commanded(pos.latitude, pos.longitude, targetZoom, tilted)) {
      session.current = {
        ...session.current,
        sel: selected,
        focused: true,
        zoom: targetZoom,
      };
      return;
    }
    // The opening gesture is still running — see `settling`. The session is left untouched so the next
    // re-centre still measures itself against the command that is actually on screen.
    // A tilt CHANGE is exempt — see the pair path above.
    if (!zoomIn && session.current.tilted === tilted && settling()) return;
    // ALONG THE VEHICLE'S OWN TRACK. `pos.bearing` is the heading already resolved for this vehicle —
    // reported for trains and buses, derived from displacement for trams (see deriveBearings) — so
    // looking along it is looking the way the thing is actually going. Left alone when the vehicle has
    // no heading at all, rather than snapped north.
    //
    // Levelling on the way out is a TRANSITION, not a per-pass default: forcing bearing 0 every poll
    // would undo any rotation the user set by hand while following.
    // NOT PAIRED ANY MORE, so the pair's rotation is not a live question: the heading here comes with
    // the tilt instead. Cleared rather than left set, or re-joining would open already turned with the
    // toggle offering to turn it back.
    if (facingVehicle) setFacingVehicle(false);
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
    // Nothing to re-centre into. On a landscape phone the sheet covers all but ~30px of the viewport, and
    // the offset below would shift the camera far enough to put the vehicle under the sheet — so the map
    // panned and the vehicle became less visible, not more. The session state above is still updated, so
    // dragging the sheet back down re-centres properly.
    if (!hasMapRoom()) return;
    // Per-poll re-centre matches the marker's glide exactly — same duration (VEHICLES.animationMs) and
    // same easing (easeInOutQuad) — so the camera and marker move as one and the marker stays pinned to
    // the focus point throughout, instead of drifting off and snapping back. The session-start zoom-in
    // is a distinct focus gesture (longer duration), but shares the easing for a consistent feel.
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

  // A user pan/zoom exits follow mode (only for a vehicle — a static stop/route isn't "followed", so
  // panning it shouldn't stop its list auto-scroll). Our own camera moves are not user moves, so
  // following never turns itself off; see useUserCameraMove for what counts.
  const followingVehicle = React.useRef(false);
  React.useEffect(() => {
    followingVehicle.current = !!selected.vehicle;
  }, [selected]);
  const release = React.useCallback(() => {
    if (followingVehicle.current) setAutoFocus(false);
  }, [setAutoFocus]);
  useUserCameraMove(map, release);
}
