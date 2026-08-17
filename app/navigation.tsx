import { RouteResult } from "@/types/tramtracks";
import maplibregl from "maplibre-gl";
import React from "react";
import { Panel } from "./components/Panel";
import { PillButton } from "./components/PillButton";
import { COLORS, STROKE } from "./constants";
import { Point } from "./lib/geo";
import { LAYERS, SOURCES } from "./lib/map-layers";
import { MapContext } from "./maps";
import { getFitPadding } from "./useLayoutMode";

const PIN_COLOR = [COLORS.pinStart, COLORS.pinEnd]; // A = green, B = red
const SOURCE = SOURCES.navigation;
const LAYER = LAYERS.navigation.line;

export function Navigation() {
  const { map } = React.useContext(MapContext);
  const [active, setActive] = React.useState(false);
  const [points, setPoints] = React.useState<Point[]>([]);
  const [result, setResult] = React.useState<RouteResult | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const pointsRef = React.useRef<Point[]>([]);
  React.useEffect(() => {
    pointsRef.current = points;
  }, [points]);

  const markersRef = React.useRef<maplibregl.Marker[]>([]);
  const navSourceRef = React.useRef<maplibregl.GeoJSONSource | null>(null);
  const navBuiltRef = React.useRef(false);

  // Set up the nav-route GeoJSON source + layer once the map is ready.
  React.useEffect(() => {
    if (!map || navBuiltRef.current) return;
    map.addSource(SOURCE, {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    // Add nav route between route lines and the selection highlight.
    map.addLayer(
      {
        id: LAYER,
        type: "line",
        source: SOURCE,
        layout: { "line-join": "round", "line-cap": "round" },
        paint: { "line-color": COLORS.navRoute, "line-width": STROKE.route },
      },
      LAYERS.selectedRoute.line,
    );
    navSourceRef.current = map.getSource(SOURCE) as maplibregl.GeoJSONSource;
    navBuiltRef.current = true;
    // Remove the layer + source on unmount so a later remount (e.g. resizing across the desktop/mobile
    // breakpoint, where Navigation is desktop-only) doesn't hit "source already exists" and crash.
    return () => {
      // The map may already be gone (a dev HMR full remount removes it via @refresh reset, taking its
      // layers/source with it) — guard so a throwing cleanup doesn't wedge hot reload into a hard refresh.
      // The refs still reset either way, so the next mount rebuilds on the fresh map.
      try {
        if (map.getLayer(LAYER)) map.removeLayer(LAYER);
        if (map.getSource(SOURCE)) map.removeSource(SOURCE);
      } catch {
        // Map already torn down — nothing to clean up.
      }
      navSourceRef.current = null;
      navBuiltRef.current = false;
    };
  }, [map]);

  const clearPath = React.useCallback(() => {
    navSourceRef.current?.setData({ type: "FeatureCollection", features: [] });
  }, []);

  const clearAll = React.useCallback(() => {
    setPoints([]);
    setResult(null);
    setError(null);
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];
    clearPath();
  }, [clearPath]);

  const runRoute = React.useCallback(
    async (a: Point, b: Point) => {
      if (!map) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(
          `/api/tramroute?from=${a.latitude},${a.longitude}&to=${b.latitude},${b.longitude}`,
        );
        const res: RouteResult = await response.json();
        clearPath();
        if (!res.found || !res.path.length) {
          setResult(null);
          setError("No on-track route found between these points.");
          return;
        }
        setResult(res);
        // Update GeoJSON source with the route path.
        navSourceRef.current?.setData({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: {
                type: "LineString",
                coordinates: res.path.map((pt) => [pt.longitude, pt.latitude]),
              },
            },
          ],
        });
        const lngs = res.path.map((pt) => pt.longitude);
        const lats = res.path.map((pt) => pt.latitude);
        map.fitBounds(
          [
            [Math.min(...lngs), Math.min(...lats)],
            [Math.max(...lngs), Math.max(...lats)],
          ],
          { padding: getFitPadding() },
        );
      } catch {
        setError("Routing request failed.");
      } finally {
        setLoading(false);
      }
    },
    [map, clearPath],
  );

  // Map clicks set A, then B (which routes), then start over.
  React.useEffect(() => {
    if (!map || !active) return;
    const handler = (e: maplibregl.MapMouseEvent) => {
      const ll: Point = { latitude: e.lngLat.lat, longitude: e.lngLat.lng };
      const prev = pointsRef.current;
      let next: Point[];
      if (prev.length >= 2) {
        clearPath();
        setResult(null);
        setError(null);
        next = [ll];
      } else {
        next = [...prev, ll];
      }
      setPoints(next);
      if (next.length === 2) runRoute(next[0], next[1]);
    };
    map.on("click", handler);
    return () => {
      map.off("click", handler);
    };
  }, [map, active, clearPath, runRoute]);

  // A/B pin markers.
  React.useEffect(() => {
    if (!map) return;
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = points.map((point, i) => {
      const pin = document.createElement("div");
      pin.textContent = i === 0 ? "A" : "B";
      Object.assign(pin.style, {
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        width: "24px",
        height: "24px",
        borderRadius: "9999px",
        background: PIN_COLOR[i] ?? PIN_COLOR[1],
        border: `2px solid ${COLORS.white}`,
        color: COLORS.white,
        font: "700 13px system-ui, sans-serif",
        boxShadow: "0 1px 4px rgba(0,0,0,0.5)",
        cursor: "default",
      } satisfies Partial<CSSStyleDeclaration>);
      return new maplibregl.Marker({ element: pin })
        .setLngLat([point.longitude, point.latitude])
        .addTo(map);
    });
  }, [map, points]);

  if (!map) return null;

  const fmtDist = (m: number) =>
    m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
  const fmtDur = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;

  return (
    <Panel className="bottom-3 left-3 w-64">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-base md:text-sm font-semibold">Tram navigation</h2>
        <PillButton
          active={active}
          onClick={() => {
            const next = !active;
            setActive(next);
            if (!next) clearAll();
          }}
        >
          {active ? "On" : "Plan trip"}
        </PillButton>
      </div>

      {active && (
        <div className="border-t border-white/10 px-4 py-3 text-sm md:text-xs">
          <ol className="space-y-1 text-zinc-300">
            <li className={points.length >= 1 ? "text-emerald-400" : ""}>
              ① Click the map to set <b>A</b> (start){points[0] && " ✓"}
            </li>
            <li className={points.length >= 2 ? "text-red-400" : ""}>
              ② Click again to set <b>B</b> (destination){points[1] && " ✓"}
            </li>
          </ol>

          {loading && <p className="mt-3 text-zinc-400">Routing…</p>}
          {error && <p className="mt-3 text-amber-400">{error}</p>}
          {result && (
            <div className="mt-3 flex items-center gap-4 border-t border-white/10 pt-3">
              <div>
                <div className="text-base font-semibold text-cyan-300">
                  {fmtDist(result.distance_m)}
                </div>
                <div className="text-zinc-500">on-track distance</div>
              </div>
              <div>
                <div className="text-base font-semibold">
                  ~{fmtDur(result.duration_s)}
                </div>
                <div className="text-zinc-500">est. running time</div>
              </div>
            </div>
          )}

          {points.length > 0 && (
            <PillButton onClick={clearAll} className="mt-3 w-full">
              Clear
            </PillButton>
          )}
        </div>
      )}
    </Panel>
  );
}
