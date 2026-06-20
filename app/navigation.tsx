import { LatLng, RouteResult } from "@/types/tramtracks";
import React from "react";
import { MapContext } from "./maps";

const PIN_COLOR = ["#22c55e", "#ef4444"]; // A = green, B = red

export function Navigation() {
  const { map } = React.useContext(MapContext);
  const [active, setActive] = React.useState(false);
  const [points, setPoints] = React.useState<LatLng[]>([]);
  const [result, setResult] = React.useState<RouteResult | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const pointsRef = React.useRef<LatLng[]>([]);
  React.useEffect(() => {
    pointsRef.current = points;
  }, [points]);

  const markersRef = React.useRef<google.maps.marker.AdvancedMarkerElement[]>(
    [],
  );
  const pathRef = React.useRef<google.maps.Polyline[]>([]);

  const clearPath = React.useCallback(() => {
    pathRef.current.forEach((line) => line.setMap(null));
    pathRef.current = [];
  }, []);

  const clearAll = React.useCallback(() => {
    setPoints([]);
    setResult(null);
    setError(null);
    markersRef.current.forEach((marker) => (marker.map = null));
    markersRef.current = [];
    clearPath();
  }, [clearPath]);

  // Fetch the on-track route and draw it. Called from the click handler (an
  // event callback) so no setState happens synchronously inside an effect.
  const runRoute = React.useCallback(
    async (a: LatLng, b: LatLng) => {
      if (!map) return;
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(
          `/api/tramroute?from=${a.lat},${a.lng}&to=${b.lat},${b.lng}`,
        );
        const res: RouteResult = await response.json();
        clearPath();
        if (!res.found || !res.path.length) {
          setResult(null);
          setError("No on-track route found between these points.");
          return;
        }
        setResult(res);
        const casing = new google.maps.Polyline({
          map,
          path: res.path,
          strokeColor: "#ffffff",
          strokeWeight: 9,
          strokeOpacity: 0.9,
          zIndex: 999_998,
        });
        const core = new google.maps.Polyline({
          map,
          path: res.path,
          strokeColor: "#22d3ee",
          strokeWeight: 5,
          zIndex: 999_999,
        });
        pathRef.current = [casing, core];
        const bounds = new google.maps.LatLngBounds();
        res.path.forEach((pt) => bounds.extend(pt));
        map.fitBounds(bounds, 80);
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
    const listener = map.addListener(
      "click",
      (event: google.maps.MapMouseEvent) => {
        if (!event.latLng) return;
        const ll = { lat: event.latLng.lat(), lng: event.latLng.lng() };
        const prev = pointsRef.current;
        let next: LatLng[];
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
      },
    );
    return () => listener.remove();
  }, [map, active, clearPath, runRoute]);

  // A/B pin markers (imperative — no React state).
  React.useEffect(() => {
    if (!map) return;
    markersRef.current.forEach((marker) => (marker.map = null));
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
        border: "2px solid #ffffff",
        color: "#ffffff",
        font: "700 13px system-ui, sans-serif",
        boxShadow: "0 1px 4px rgba(0,0,0,0.5)",
      } satisfies Partial<CSSStyleDeclaration>);
      return new google.maps.marker.AdvancedMarkerElement({
        map,
        position: point,
        content: pin,
        zIndex: 1_000_000,
      });
    });
  }, [map, points]);

  if (!map) return null;

  const fmtDist = (m: number) =>
    m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
  const fmtDur = (s: number) => `${Math.max(1, Math.round(s / 60))} min`;

  return (
    <div className="absolute right-3 top-3 z-10 w-64 rounded-xl bg-zinc-900/90 text-zinc-100 shadow-2xl ring-1 ring-white/10 backdrop-blur">
      <div className="flex items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-sm font-semibold">Tram navigation</h2>
        <button
          onClick={() => {
            const next = !active;
            setActive(next);
            if (!next) clearAll();
          }}
          className={`rounded-md px-2 py-1 text-xs font-medium ${
            active ? "bg-cyan-500 text-zinc-900" : "bg-white/10 hover:bg-white/20"
          }`}
        >
          {active ? "On" : "Plan trip"}
        </button>
      </div>

      {active && (
        <div className="border-t border-white/10 px-4 py-3 text-xs">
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
            <button
              onClick={clearAll}
              className="mt-3 w-full rounded-md bg-white/10 px-2 py-1 text-xs hover:bg-white/20"
            >
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}
