import { transit_realtime } from "gtfs-realtime-bindings/gtfs-realtime";
import maplibregl from "maplibre-gl";
import React from "react";
import { MAP, VEHICLES } from "./constants";
import { easeInOutQuad } from "./lib/ease";
import type { Selected } from "./maps";
import { getFitOffset, useSheetHalfHeight } from "./useLayoutMode";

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
  map: maplibregl.Map | null;
  selected: Selected;
  autoFocus: boolean;
  setAutoFocus: React.Dispatch<React.SetStateAction<boolean>>;
  vehicleMap: Map<string, transit_realtime.IVehiclePosition>;
}) {
  // Which selection we're following, and whether this session has already zoomed in.
  const session = React.useRef<{ sel: Selected | null; focused: boolean }>({
    sel: null,
    focused: false,
  });

  // The sheet's live mid height — re-centre (below) when it settles, not just on the next poll.
  const sheetHalfHeight = useSheetHalfHeight();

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
    session.current = { sel: selected, focused: true };
    void sheetHalfHeight; // dependency-only: re-centre (no re-zoom) when the settled mid height changes
    // Per-poll re-centre matches the marker's glide exactly — same duration (VEHICLES.animationMs) and
    // same easing (easeInOutQuad) — so the camera and marker move as one and the marker stays pinned to
    // the focus point throughout, instead of drifting off and snapping back. The session-start zoom-in
    // is a distinct focus gesture (it also changes zoom), but shares the easing for a consistent feel.
    map.easeTo({
      center: [pos.longitude, pos.latitude],
      ...(zoomIn
        ? { zoom: Math.max(map.getZoom() ?? 0, MAP.zoom.focus.vehicle) }
        : {}),
      offset: getFitOffset(),
      duration: zoomIn ? 700 : VEHICLES.animationMs,
      easing: easeInOutQuad,
    });
  }, [map, selected, autoFocus, vehicleMap, sheetHalfHeight]);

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
