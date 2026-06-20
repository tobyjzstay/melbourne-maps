import React from "react";
import { MapContext, View } from "./maps";

type Layout = {
  ways: {
    oneway: boolean;
    service: string | null;
    coords: [number, number][];
  }[];
  switches: [number, number][];
};

const TWO_WAY = "#f59e0b"; // amber
const ONE_WAY = "#38bdf8"; // sky

export function TrackLayout() {
  const { map, view, setView } = React.useContext(MapContext);
  const [loading, setLoading] = React.useState(false);

  const linesRef = React.useRef<google.maps.Polyline[]>([]);
  const switchesRef = React.useRef<google.maps.marker.AdvancedMarkerElement[]>(
    [],
  );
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
    if (view !== "tracks") {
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
                strokeColor: way.oneway ? ONE_WAY : TWO_WAY,
                strokeWeight: 2,
                strokeOpacity: 0.9,
                clickable: false,
                zIndex: 50,
              }),
            );
          }
          for (const [lat, lng] of data.switches) {
            const dot = document.createElement("div");
            Object.assign(dot.style, {
              width: "7px",
              height: "7px",
              borderRadius: "9999px",
              background: "#ffffff",
              border: "1.5px solid #0f172a",
              boxShadow: "0 0 2px rgba(0,0,0,0.6)",
            } satisfies Partial<CSSStyleDeclaration>);
            switchesRef.current.push(
              new google.maps.marker.AdvancedMarkerElement({
                map,
                position: { lat, lng },
                content: dot,
                zIndex: 60,
              }),
            );
          }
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
  }, [map, view, setOverlayVisible]);

  if (!map) return null;

  return (
    <div className="absolute left-1/2 top-3 z-10 flex -translate-x-1/2 flex-col items-center gap-2">
      <div className="flex rounded-lg bg-zinc-900/90 p-1 text-xs shadow-2xl ring-1 ring-white/10 backdrop-blur">
        {(["routes", "tracks"] as View[]).map((v) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`rounded-md px-3 py-1 font-medium ${
              view === v
                ? "bg-cyan-500 text-zinc-900"
                : "text-zinc-300 hover:bg-white/10"
            }`}
          >
            {v === "routes" ? "Routes" : "Track layout"}
          </button>
        ))}
      </div>

      {view === "tracks" && (
        <div className="flex items-center gap-3 rounded-lg bg-zinc-900/90 px-3 py-1.5 text-[11px] text-zinc-300 shadow-2xl ring-1 ring-white/10 backdrop-blur">
          {loading ? (
            <span>Loading network…</span>
          ) : (
            <>
              <span className="flex items-center gap-1">
                <span
                  className="inline-block h-0.5 w-4 rounded"
                  style={{ background: TWO_WAY }}
                />
                two-way
              </span>
              <span className="flex items-center gap-1">
                <span
                  className="inline-block h-0.5 w-4 rounded"
                  style={{ background: ONE_WAY }}
                />
                one-way
              </span>
              <span className="flex items-center gap-1">
                <span className="inline-block h-2 w-2 rounded-full border border-slate-900 bg-white" />
                switch
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
