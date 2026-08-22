import { RailCategory } from "./rail";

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
// Set flattened to an array (JSON has no Set). All fields optional so a partial/older blob still hydrates
// (missing keys fall back to defaults in useMapSettings).
export type StoredSettings = {
  showTracks: boolean;
  railNetwork: RailCategory | null;
  showVehicles: boolean;
  showVehicleId: boolean;
  showVehicleLabel: boolean;
  showVehicleType: boolean;
  showVehicleUpdated: boolean;
  showRouteLabels: boolean;
  showArrows: boolean;
  showTicks: boolean;
  networkModes: string[];
  nightMode: boolean;
  activeToday: boolean;
};

type Stored = {
  version: number;
  settings?: Partial<StoredSettings>;
  hiddenRoutes?: string[];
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
