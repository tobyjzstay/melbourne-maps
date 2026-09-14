import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP, VEHICLES } from "../constants";
import { easeInOutQuad } from "../lib/ease";
import type { Selected } from "../map/maps";
import { getFitOffset, hasMapRoom, useSheetHeight } from "./useLayoutMode";

// Follow a selected vehicle. While `autoFocus` is on, keep the map centred on the vehicle's LIVE
// position each poll — read fresh from `vehicleMap`, since `selected.vehicle` is only the snapshot from
// selection time. Starting a focus session (a new selection, or the Focus button re-arming follow) also
// zooms in like the old one-shot focus; later polls just pan. A user pan/zoom of the map turns follow
// off so it never fights the user; the Focus button re-arms it.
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
  // Which selection we're following, whether this session has already zoomed in, and the zoom it settled
  // on (re-used by every re-centre so one can't undo the zoom-in — see below).
  const session = React.useRef<{
    focused: boolean;
    sel: Selected | null;
    zoom: number;
  }>({
    sel: null,
    focused: false,
    zoom: 0,
  });

  // The sheet's CURRENT settled snap height — re-centre (below) when it changes (the sheet settles to a
  // new snap, e.g. dragged from half to peek), so the followed vehicle re-fits the map now visible above
  // it. getFitOffset reads this (capped at the mid height, so full is a no-op — see getFitPadding).
  const sheetHeight = useSheetHeight();

  React.useEffect(() => {
    if (!map || !selected.vehicle || !autoFocus) {
      // Not following → mark unfocused so re-arming (autoFocus back on) counts as a fresh session.
      session.current.focused = false;
      return;
    }
    const v = selected.vehicle;
    const id = v.vehicle?.id ?? v.trip?.tripId ?? "";
    const pos = (vehicleMap.get(id) ?? v).position;
    if (pos?.latitude == null || pos?.longitude == null) return;
    // Zoom in when the session starts (new selection or just re-armed); otherwise just re-centre.
    const zoomIn = session.current.sel !== selected || !session.current.focused;
    // The session's target zoom, captured once at start and re-used by every re-centre. Crucially the
    // re-centre still passes `zoom: targetZoom` rather than omitting it — omitting freezes the camera at
    // its CURRENT zoom, so a re-centre firing mid-zoom-in (on mobile the sheet publishes a new mid height
    // a frame after selection, re-running this effect) would cancel the zoom, leaving the vehicle merely
    // centred at the old zoom. Passing the same target keeps the zoom-in going / holds it steady.
    const targetZoom = zoomIn
      ? Math.max(map.getZoom() ?? 0, MAP.zoom.focus.vehicle)
      : session.current.zoom;
    session.current = { sel: selected, focused: true, zoom: targetZoom };
    void sheetHeight; // dependency-only: re-centre (keeping the session zoom) when the snap height settles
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
      offset: getFitOffset(),
      duration: zoomIn ? 700 : VEHICLES.animationMs,
      easing: easeInOutQuad,
    });
  }, [map, selected, autoFocus, vehicleMap, sheetHeight]);

  // A user pan/zoom exits follow mode (only for a vehicle — a static stop/route isn't "followed", so
  // panning it shouldn't stop its list auto-scroll). movestart carries an originalEvent for user
  // gestures; our own easeTo above does not, so following never turns itself off.
  const followingVehicle = React.useRef(false);
  React.useEffect(() => {
    followingVehicle.current = !!selected.vehicle;
  }, [selected]);
  React.useEffect(() => {
    if (!map) return;
    const onMoveStart = (e: { originalEvent?: unknown }) => {
      if (e.originalEvent && followingVehicle.current) setAutoFocus(false);
    };
    map.on("movestart", onMoveStart);
    return () => {
      map.off("movestart", onMoveStart);
    };
  }, [map, setAutoFocus]);
}
