// One localStorage object for the persisted filters: the display settings plus the hidden route ids. Two
// independent owners write their own slice — useMapSettings owns `settings`, maps.tsx owns `hiddenRoutes` —
// so each save is a read-modify-write of the shared key (safe: localStorage is synchronous and there's no
// cross-tab concurrency within a commit). The whole app is client-only (dynamic import, ssr:false), so
// reading storage during a lazy initializer can't cause a hydration mismatch.
//
// Bump VERSION when the stored shape changes incompatibly; an unrecognised version is ignored (falls back
// to defaults) rather than crashing — the simplest safe "migration" for now.
const KEY = "melbourne-maps:filters";
const VERSION = 1;

// The display settings as stored: MapSettings minus the runtime-only `debugMode`, with the `networkModes`
// Sets flattened to arrays (JSON has no Set). All fields optional so a partial/older blob still hydrates
// (missing keys fall back to defaults in useMapSettings).
export type StoredSettings = {
  fleetClasses: string[];
  networkModes: string[];
  nightMode: boolean;
  railTrack: boolean;
  showArrows: boolean;
  showRouteLabels: boolean;
  showTicks: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  showVehicles: boolean;
  showVehicleType: boolean;
  showVehicleUpdated: boolean;
  tramTrack: boolean;
};

type Stored = {
  /** The modes that were ON last time — the feeds whose geometry and stops the map was drawing.
   *
   *  Stored so the FIRST request can ask for what this user actually has selected. It is derivable from
   *  `hiddenRoutes`, but only once the routes have arrived (a route id says nothing about its mode on
   *  its own), and waiting for that would either serialise the two or send a guess. */
  activeFeeds?: string[];
  hiddenRoutes?: string[];
  settings?: Partial<StoredSettings>;
  version: number;
};

function read(): Stored | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as Stored) : null;
    return parsed && parsed.version === VERSION ? parsed : null;
  } catch {
    return null;
  }
}

function write(patch: Partial<Stored>) {
  if (typeof window === "undefined") return;
  try {
    const cur = read() ?? { version: VERSION };
    window.localStorage.setItem(
      KEY,
      JSON.stringify({ ...cur, ...patch, version: VERSION }),
    );
  } catch {
    // Quota exceeded / storage disabled / private mode — persistence is best-effort, never fatal.
  }
}

export function loadStoredSettings(): Partial<StoredSettings> | null {
  return read()?.settings ?? null;
}

export function saveStoredSettings(settings: StoredSettings) {
  write({ settings });
}

export function loadHiddenRoutes(): string[] | null {
  return read()?.hiddenRoutes ?? null;
}

export function saveHiddenRoutes(hiddenRoutes: string[]) {
  write({ hiddenRoutes });
}

/** The modes that were on at the end of the last visit, or null for a first visit (the caller then
 *  falls back to DEFAULT_SHOWN_FEEDS — which is a default SETTING, not a thing to always fetch). */
export function loadActiveFeeds(): string[] | null {
  return read()?.activeFeeds ?? null;
}

export function saveActiveFeeds(activeFeeds: string[]) {
  write({ activeFeeds });
}
