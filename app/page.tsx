"use client";

import dynamic from "next/dynamic";

// MapLibre GL uses browser APIs; disable SSR to avoid server-side failures.
const Maps = dynamic(() => import("./map/maps"), { ssr: false });

export default function App() {
  return <Maps />;
}
