// One localStorage object for the persisted filters. Two owners write their own slice (useMapSettings
// `settings`, maps.tsx `hiddenRoutes`), so each save is a read-modify-write of the shared key. The app is
// client-only (ssr:false), so reading storage in a lazy initializer can't cause a hydration mismatch.
//
// Bump VERSION when the stored shape changes incompatibly; an unrecognised version falls back to defaults.
const KEY = "melbourne-maps:filters";
const VERSION = 1;

// MapSettings minus the runtime-only `debugMode`, with `networkModes` Sets as arrays. All optional, so an
// older blob still hydrates.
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
  /** The modes that were on last time, so the first request can ask for them. Derivable from `hiddenRoutes`
   *  only once the routes have arrived, which would serialise the two requests. */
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

/** Null for a first visit; the caller then falls back to DEFAULT_SHOWN_FEEDS. */
export function loadActiveFeeds(): string[] | null {
  return read()?.activeFeeds ?? null;
}

export function saveActiveFeeds(activeFeeds: string[]) {
  write({ activeFeeds });
}
