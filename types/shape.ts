import type { VariantKind } from "@/app/lib/variants";

/** A shape's geometry: latitudes and longitudes interleaved in one flat array, in sequence order,
 *  `[lat0, lon0, lat1, lon1, …]`. The wire format kept as it arrives: 83,511 points cost ~1.3 MB this way
 *  against ~7 MB as point objects.
 *
 *  Lat first, then lon. GeoJSON is the other way round; lineCoords is the one place that should swap them.
 *
 *  Identity is load-bearing: shapes sharing a geometry (PTV reissues one path under several shape_ids)
 *  share one array instance, and callers dedup on it (`new Set<ShapePath>()`, WeakMap caches). Copying an
 *  array silently breaks that. */
export type ShapePath = number[];

export const COORDS_PER_POINT = 2;

/** Not `path.length`, which counts coordinates. */
export const pointCount = (path: ShapePath): number =>
  path.length / COORDS_PER_POINT;

export const latAt = (path: ShapePath, i: number): number =>
  path[i * COORDS_PER_POINT];

export const lonAt = (path: ShapePath, i: number): number =>
  path[i * COORDS_PER_POINT + 1];

/** A shape as /api/shapes serves it for the modes asked for, and the map draws it. The list half: a field
 *  only one shape at a time needs belongs in `ShapeDetail`, as with Stop/StopDetail. */
export type Shape = {
  /** The store's geom_idx: the stable key shared by every reissue of one physical path. The selection
   *  matches its drawn shapes by this, not by shape_id. */
  geom?: number;
  id: string;
  /** Decides the badge suffix: "1" for a main tram, "1a" an alternative service, "1d" a depot run. */
  kind: VariantKind;
  /** Drawn on the default browse map: the is_main winner, or a canonical-line shape for metro + buses. The
   *  routes-line layer filters on exactly this. */
  mainLine?: boolean;
  path: ShapePath;
  routeId: string;
  /** An express or limited-stops variant: it runs past stops the all-stops pattern calls at. */
  skips?: boolean;
  /** The stops this shape calls at, in order, so direction ticks can be computed on the client. Proximity
   *  is no substitute: a stop 20 m from a line it doesn't serve would get a tick. 1 KB for 141 shapes,
   *  against 1.28 MB gzipped when the server shipped the ticks. */
  stopIds?: string[];
};

/** What a shape is within its route+direction.
 *
 *  Default is exactly the set the browse map fetches on load (in practice ingest picks the busiest
 *  pattern). Alternative is everything ridable that the map doesn't draw unprompted: diversions, short
 *  workings, withdrawn patterns and their reissues. Depot is a run ending at a tram depot, trams only,
 *  because the depot list is TramTracker StopNos bridged at ingest.
 */
export enum ShapeKind {
  Alternative = "alternative",
  Default = "default",
  Depot = "depot",
}

/** Everything about one shape (/api/shapes?shape_id=): fields read only for the selected shape or one
 *  expanded route, held back from the list, which multiplies across every shape of every mode. */
export type ShapeDetail = Shape & {
  /** From an archived weekly feed, absent from the current one. Carries the geometry index rather than a
   *  bare flag, because that index is an exact identity. */
  archived?: { geom: number };
  /** Union of every service period: the day badge. */
  days: number;
  direction: number;
  /** Representative trip's first→last-stop span, seconds; with a start time, estimates a vehicle's journey
   *  end. Absent for synthetic shapes with no timetable. */
  duration?: number;
  headsign: string;
  /** The single is_main winner for its route+direction, not its tails. */
  isMain: boolean;
  /** The pattern id of the all-stops member among the patterns merged into one variant. Null when this
   *  shape merges with nothing. */
  mergeGroup?: number | null;
  /** Patterns sharing a route+direction+parent-station sequence collapse, merging a train's platform-only
   *  variants. Null for trams and buses, which have no parent stations. */
  parentGroup?: number | null;
  /** -1 when the shape has no usable pattern. */
  pattern: number;
  /** First-stop departure minutes by weekday (Mon=0 … Sun=6), date-accurate for the current week. */
  schedule?: number[][];
  /** For the stop list and the timeline. */
  tripId: string;
  /** The busiest pattern is its route's representative. */
  trips: number;
  /** [earliest start_date, latest end_date], YYYYMMDD. Drives the variant period chip. */
  validity?: [string, string];
};

/** The fields drawing a line needs. A subset of Shape, so the list half of /api/shapes satisfies it and a
 *  ShapeDetail drops in wherever one has been fetched. */
export type ShapeRender = Pick<Shape, "kind" | "routeId"> &
  Partial<
    Pick<
      ShapeDetail,
      "archived" | "geom" | "mainLine" | "skips" | "stopIds" | "tripId"
    >
  >;
