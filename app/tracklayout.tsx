import React from "react";
import { COLORS, STROKE } from "./constants";
import { MapContext } from "./maps";
import { getZIndex, ZIndexLayer } from "./util";

type Layout = {
  ways: {
    oneway: boolean;
    service: string | null;
    coords: [number, number][];
  }[];
  switches: [number, number][];
};

export function TrackLayout() {
  const { map, showTracks, setShowTracks } = React.useContext(MapContext);
  const [loading, setLoading] = React.useState(false);

  const linesRef = React.useRef<google.maps.Polyline[]>([]);
  const switchesRef = React.useRef<google.maps.marker.AdvancedMarkerElement[]>([]);
  const builtRef = React.useRef(false);

  const setOverlayVisible = React.useCallback(
    (visible: boolean) => {
      linesRef.current.forEach((line) => line.setVisible(visible));
      switchesRef.current.forEach((m) => (m.map = visible ? map : null));
    },
    [map],
  );

  // Build the full-network overlay once, then just toggle its visibility.
  React.useEffect(() => {
    if (!map) return;
    if (!showTracks) {
      setOverlayVisible(false);
      return;
    }
    let cancelled = false;
    (async () => {
      if (!builtRef.current) {
        setLoading(true);
        try {
          const data: Layout = await (await fetch("/api/tracklayout")).json();
          if (cancelled) return;
          for (const way of data.ways) {
            linesRef.current.push(
              new google.maps.Polyline({
                map,
                path: way.coords.map(([lat, lng]) => ({ lat, lng })),
                strokeColor: COLORS.track,
                strokeWeight: STROKE.track,
                clickable: false,
                zIndex: getZIndex(0, ZIndexLayer.TRACK),
              }),
            );
          }
          // for (const [lat, lng] of data.switches) {
          //   const dot = document.createElement("div");
          //   Object.assign(dot.style, {
          //     width: "7px",
          //     height: "7px",
          //     borderRadius: "9999px",
          //     background: "#ffffff",
          //     border: "1.5px solid #0f172a",
          //     boxShadow: "0 0 2px rgba(0,0,0,0.6)",
          //   } satisfies Partial<CSSStyleDeclaration>);
          //   switchesRef.current.push(
          //     new google.maps.marker.AdvancedMarkerElement({
          //       map,
          //       position: { lat, lng },
          //       content: dot,
          //       zIndex: 60,
          //     }),
          //   );
          // }
          builtRef.current = true;
        } finally {
          if (!cancelled) setLoading(false);
        }
      }
      if (!cancelled) setOverlayVisible(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [map, showTracks, setOverlayVisible]);

  if (!map) return null;

  return null;
}
