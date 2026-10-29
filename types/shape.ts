import type { VariantKind } from "@/app/lib/variants";

/** A shape's geometry as the app holds it: latitudes and longitudes interleaved in one flat array,
 *  already in sequence order — `[lat0, lon0, lat1, lon1, …]`.
 *
 *  This is the wire format kept as it arrives, not a decoded form of it. The endpoint sends exactly
 *  this; the client used to expand every pair into a GTFS-shaped point object:
 *
 *      { shape_id: "", shape_pt_lat, shape_pt_lon, shape_pt_sequence: i >> 1 }
 *
 *  Two of those four fields were degenerate — `shape_id` was the empty string on every point, and the
 *  sequence was the array index — and no consumer read either. They all unwrapped the objects straight
 *  back into coordinate pairs, three of them behind WeakMap caches to avoid paying for it twice. Keeping
 *  the flat array skips the expansion, the allocation and the unwrapping: measured on the default three
 *  modes, 83,511 points cost ~1.3 MB this way against ~7 MB as objects, and ~17 MB against ~93 MB with
 *  every mode switched on.
 *
 *  LAT FIRST, THEN LON. GeoJSON is the other way round, so anything handing these to MapLibre has to
 *  swap them — see lineCoords, which is the one place that should.
 *
 *  IDENTITY IS LOAD-BEARING. Shapes that share a geometry (PTV reissues the same path under several
 *  shape_ids) share one array instance, and callers dedup on that instance: `new Set<ShapePath>()` in
 *  the selection layer, and the WeakMap caches keyed by it. Copy an array and that dedup silently
 *  stops working. */
export type ShapePath = number[];

/** How many numbers make one point. Named because `i += 2` and `i >> 1` read as magic otherwise. */
export const COORDS_PER_POINT = 2;

/** The number of points in a path — NOT its length, which counts coordinates. */
export const pointCount = (path: ShapePath): number =>
  path.length / COORDS_PER_POINT;

/** The latitude of point `i`. */
export const latAt = (path: ShapePath, i: number): number =>
  path[i * COORDS_PER_POINT];

/** The longitude of point `i`. */
export const lonAt = (path: ShapePath, i: number): number =>
  path[i * COORDS_PER_POINT + 1];

/** A shape as the app holds it — the shape /api/shapes serves for every shape of the modes asked for,
 *  and the one the map draws from.
 *
 *  This is the LIST half, deliberately: it is multiplied by every shape of every mode switched on, so a
 *  field only one shape at a time ever needs belongs in `ShapeDetail` instead. The split mirrors
 *  Stop/StopDetail, and for the same reason.
 *
 *  `path` is shared by reference between shapes that run the same geometry — see ShapePath. */
export type Shape = {
  /** Geometry id (the store's geom_idx) — the stable key shared by every reissue of one physical path.
   *  The selection matches its drawn shapes by this, not by shape_id. */
  geom?: number;
  id: string;
  /** This shape's chosen role among its route's variants. Decides the badge suffix: a main tram shows
   *  "1", an alternative service "1a", a depot run "1d". */
  kind: VariantKind;
  /** Drawn on the default browse map — the is_main winner, or a canonical-line shape for metro + buses.
   *  The routes-line layer filters on exactly this. */
  mainLine?: boolean;
  path: ShapePath;
  routeId: string;
  /** An express or limited-stops variant: it runs past stops the all-stops pattern calls at. */
  skips?: boolean;
  /** The stops this shape calls at, in order, as stop_ids.
   *
   *  Here so the DIRECTION TICKS can be computed on the client. A tick is the point on the polyline
   *  nearest one of its stops, pointing at it — a pure function of the geometry, that stop's position
   *  and the route's colour, all of which the client already holds. The one thing it could not know was
   *  WHICH stops a shape serves, and proximity is not an answer: a stop 20 m from a line it does not
   *  serve would get a tick.
   *
   *  Sending the input rather than the output is what makes it small. The server used to compute every
   *  tick for the whole network and ship them — 120,818 point features, 1.28 MB gzipped, of which the
   *  default view draws 3,858. These ids are 1 KB for the same 141 shapes. */
  stopIds?: string[];
};

/** Everything about ONE shape — what /api/shapes?shape_id= answers.
 *
 *  Held back from the list for the same reason each time: read only for the shape you selected, or for
 *  the one route whose variants you expanded, and multiplying it across every shape of every mode is
 *  what made the old whole-network metadata payload 4.66 MB. */
/** What a shape IS within its route+direction — one value, replacing the old kind/is_main pair.
 *
 *  Default is exactly the set the browse map fetches on load; it is not "the busiest", though in
 *  practice ingest picks the busiest pattern. Alternative is everything a passenger could in principle
 *  ride but the map does not draw unprompted: diversions, short workings, withdrawn patterns, and the
 *  reissues of all of those. Depot is a run ending at a tram depot — trams only, because the depot list
 *  is TramTracker StopNos bridged at ingest.
 */
export enum ShapeKind {
  Alternative = "alternative",
  Default = "default",
  Depot = "depot",
}

export type ShapeDetail = Shape & {
  /** This shape came from an ARCHIVED weekly feed and is absent from the current one. Carries the
   *  payload's geometry index rather than a bare flag, because that index is an EXACT identity. */
  archived?: { geom: number };
  /** All-time weekday footprint (union of every service period) — the day badge. */
  days: number;
  direction: number;
  /** Representative trip's scheduled span (first→last stop, seconds). Start time + duration estimates a
   *  vehicle's journey end. Absent for synthetic shapes with no timetable. */
  duration?: number;
  headsign: string;
  /** The ingest's chosen main shape for its route+direction (the single is_main winner, not its tails). */
  isMain: boolean;
  /** Variant-merge group: the pattern id of the all-stops member among the patterns merged into one
   *  variant. Null when this shape merges with nothing. */
  mergeGroup?: number | null;
  /** An archived shape's live merge target, when the current feed still runs its path under a new id. */
  mergeWith?: string;
  /** Parent-station group — patterns sharing a route+direction+parent-station sequence collapse, which
   *  merges a train's platform-only variants. Null for trams and buses, which have no parent stations. */
  parentGroup?: number | null;
  /** Stop-pattern id. -1 when the shape has no usable pattern. */
  pattern: number;
  /** The pattern's weekly first-stop departure minutes (Mon=0 … Sun=6), date-accurate for the current
   *  week. Was shipped for all 3,572 patterns at once; now it rides with the shape that needs it. */
  schedule?: number[][];
  /** The representative trip, for the stop list and the timeline. */
  tripId: string;
  /** How many trips run this shape — the busiest pattern is its route's representative. */
  trips: number;
  /** The pattern's service window as [earliest start_date, latest end_date], YYYYMMDD. Drives the
   *  variant period chip. Was the whole `validity` map; now per shape. */
  validity?: [string, string];
};

/** The fields drawing a line needs: its route (for the colour and the stacking group), whether it is
 *  drawn by default, and the two flags the corridor/label builders branch on.
 *
 *  A subset of Shape, so a full record satisfies it — which is the point: the list half of /api/shapes
 *  carries exactly this, and a ShapeDetail drops in behind it wherever one has been fetched. */
export type ShapeRender = Pick<Shape, "kind" | "routeId"> &
  Partial<
    Pick<
      ShapeDetail,
      "archived" | "geom" | "mainLine" | "skips" | "stopIds" | "tripId"
    >
  >;
