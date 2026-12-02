/**
 * Fill the stop fields that are ours rather than GTFS's:
 *
 *   directionId  the one travel direction the trips calling there indicate, absent where they disagree
 *                (GTFS carries direction on trips only). Drives the Inbound/Outbound chip.
 *   ptvId        the PTV Timetable API's id, from stop_url. Many-to-one against stop_id (a station's
 *                platforms share one); needed wherever PTV's answers are matched to ours by identity.
 *   stopNumber   the number on a tram stop's flag.
 *
 * Also normalises the stored record from a GTFS row to the app's `Stop` (types/stop.ts), so /api/stops stays
 * a concatenation of stored strings rather than re-serialising 28,884 stops per cache miss. Static-feed
 * only, so done once per ingest: one bulk pass does all 28k stops in ~15 s, against ~15 ms per stop when
 * direction_id was computed per request.
 *
 *   pnpm migrate:stop-fields
 */
import {
  DIRECTION_LOOP_ROUTES,
  DIRECTION_ROUTE_EXCLUSIONS,
  voteDirection,
  type StopDirectionRow,
} from "@/app/lib/stop-direction";
import { RouteType } from "@/types/gtfs";
import type { StopDetail } from "@/types/stop";
import type { GtfsStop } from "@/types/gtfs/stop";
import { TRAM_STOP_INFO_PATH, TRAM_STOPS_PATH } from "@/app/api/gtfs-data";
import { Feed } from "@/types/feed";
import { TT_STOP_PREFIX } from "@/app/lib/stop-name";
import { TRAM_STOP_MAP } from "@/app/lib/tram-stops";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { DB_PATH } from "../app/api/gtfs-data";

type Row = StopDirectionRow & { short_name: string | null; stop_id: string };

/** The feed writes it two ways, a "#45" suffix (1,579 stops) and a "53A-" prefix (54 inner-suburban ones).
 *  The (?=\\D) guard on the prefix form keeps address ranges out ("166-180 Dohertys Rd"). */
const stopNumberOfName = (name: string | undefined): string | undefined =>
  name?.match(/#([A-Za-z0-9]+)\s*$/)?.[1] ??
  name?.match(/^(\d+[A-Za-z]?)-(?=\D)/)?.[1];

// …/stop/{id}/… → the id. The only definition of this parse; everything else reads the stored field.
const ptvIdOfUrl = (url: string | undefined): number | null => {
  const matched = /\/stop\/(\d+)\//.exec(url ?? "");
  return matched ? Number(matched[1]) : null;
};

/** GTFS stop_id → TramTracker's name, from offline files (the generated StopNo→stop_id map and the
 *  stop-info blob), so ingest produces the same stops whether or not TramTracker is up. A stop mapped to
 *  several StopNos takes the first with a name. Empty when the blob hasn't been built. */
function tramDetailByStopId(): Map<
  string,
  { flagStopNo?: string; name?: string }
> {
  const out = new Map<string, { flagStopNo?: string; name?: string }>();
  let info: Record<string, { flagStopNo?: string; name?: string }>;
  try {
    info = JSON.parse(
      gunzipSync(readFileSync(TRAM_STOP_INFO_PATH)).toString(),
    ) as Record<string, { flagStopNo?: string; name?: string }>;
  } catch {
    return out; // not built yet: no TramTracker detail
  }
  for (const [stopNo, gtfsStopId] of Object.entries(TRAM_STOP_MAP)) {
    if (!gtfsStopId || out.has(gtfsStopId)) continue;
    const record = info[stopNo];
    if (record?.name || record?.flagStopNo)
      out.set(gtfsStopId, {
        name: record.name,
        flagStopNo: record.flagStopNo || undefined,
      });
  }
  return out;
}

/** The ~20 stops TramTracker serves that the feed has no stop for (the bridge maps their StopNo to `null`),
 *  inserted as stops of our own under a `tt:` prefix (`tt:1297`), which says where the record came from,
 *  since nothing in stop_times will reference it. Derived from offline files (stop directory, bridge,
 *  stop-info blob), so a checkout that hasn't run the generators simply has none. */
function unmappedTramStops(): StopDetail[] {
  let directory: { lat: number; lon: number; name: string; stopNo: number }[];
  let info: Record<string, { flagStopNo?: string }>;
  try {
    directory =
      (
        JSON.parse(gunzipSync(readFileSync(TRAM_STOPS_PATH)).toString()) as {
          stops?: { lat: number; lon: number; name: string; stopNo: number }[];
        }
      ).stops ?? [];
    info = JSON.parse(
      gunzipSync(readFileSync(TRAM_STOP_INFO_PATH)).toString(),
    ) as Record<string, { flagStopNo?: string }>;
  } catch {
    return [];
  }
  const bridge = TRAM_STOP_MAP as Record<number, string | null>;
  const out: StopDetail[] = [];
  for (const stop of directory) {
    if (bridge[stop.stopNo] != null) continue; // has a GTFS stop — not ours to invent
    const flagStopNo = info[String(stop.stopNo)]?.flagStopNo || undefined;
    out.push({
      id: `${TT_STOP_PREFIX}${stop.stopNo}`,
      name: stop.name,
      lat: stop.lat,
      lon: stop.lon,
      feed: Feed.Tram,
      modes: [Feed.Tram],
      ...(flagStopNo ? { stopNumber: flagStopNo } : {}),
    });
  }
  return out;
}

export function buildStopFields(db: DatabaseSync): {
  ambiguous: number;
  directions: number;
  ptvIds: number;
  stopNumbers: number;
  unmapped: number;
} {
  // Every (stop, route, direction, position) fact in one pass; `ends` gives each trip its first and last
  // stop_sequence. Non-main tram shapes are excluded: a diversion says nothing about which way a stop faces.
  const rows = db
    .prepare(
      `WITH ends AS (SELECT trip_id, MIN(stop_sequence) mn, MAX(stop_sequence) mx
                       FROM stop_times GROUP BY trip_id)
       SELECT st.stop_id AS stop_id, r.route_id AS route_id, r.route_type AS route_type,
              json_extract(r.json, '$.route_short_name') AS short_name, t.direction_id AS dir,
              CASE WHEN st.stop_sequence > e.mn AND st.stop_sequence < e.mx THEN 'T'
                   WHEN st.stop_sequence = e.mn THEN 'O' ELSE 'D' END AS pos
         FROM stop_times st
         JOIN ends e ON e.trip_id = st.trip_id
         JOIN trips t ON t.trip_id = st.trip_id
         JOIN routes r ON r.route_id = t.route_id
         LEFT JOIN shapes sh ON sh.shape_id = t.shape_id
        WHERE t.direction_id IN (0, 1)
          AND json_extract(r.json, '$.route_short_name') NOT IN (${DIRECTION_LOOP_ROUTES.map(() => "?").join(",")})
          AND NOT (r.route_type = ${RouteType.Tram} AND (sh.kind IS NULL OR sh.kind != 'main'))
        GROUP BY st.stop_id, r.route_id, t.direction_id, pos`,
    )
    .all(...DIRECTION_LOOP_ROUTES) as Row[];

  const tramDetail = tramDetailByStopId();

  const byStop = new Map<string, StopDirectionRow[]>();
  for (const row of rows) {
    if (DIRECTION_ROUTE_EXCLUSIONS[row.stop_id] === String(row.short_name))
      continue;
    let bucket = byStop.get(row.stop_id);
    if (!bucket) byStop.set(row.stop_id, (bucket = []));
    bucket.push(row);
  }

  // Idempotent: a re-run reads its own output, so every read below accepts either spelling and the deletes
  // take a stale field away rather than leaving two.
  const update = db.prepare("UPDATE stops SET json = ? WHERE stop_id = ?");
  let directions = 0;
  let ambiguous = 0;
  let ptvIds = 0;
  let stopNumbers = 0;
  db.exec("BEGIN");
  for (const row of db
    .prepare("SELECT stop_id, json FROM stops")
    .all() as Array<{
    json: string;
    stop_id: string;
  }>) {
    const raw = JSON.parse(row.json) as GtfsStop & StopDetail;
    const bucket = byStop.get(row.stop_id);
    const direction = bucket ? voteDirection(bucket) : null;
    if (direction != null) directions++;
    else if (bucket) ambiguous++;

    const url = raw.stop_url ?? raw.url;
    const ptvId = ptvIdOfUrl(url);
    if (ptvId != null) ptvIds++;

    // TramTracker's name wins where it has one (the sign's "A & B" form against the feed's "A/B #n"), resolved
    // here so the payload carries one name. `stopNumber` is parsed from the feed's name first, as that one has
    // the number in it.
    const gtfsName = raw.stop_name ?? raw.name;
    const tram = tramDetail.get(row.stop_id);
    const name = tram?.name ?? gtfsName;
    const modes = raw.modes ?? [];
    // TramTracker's flag number first, the feed's "#45" only as a fallback (they agree on 1,635 of 1,640 mapped
    // stops). This pass replaces the name, so parsing it alone wasn't idempotent: a second run found one number
    // where the first found 1,620.
    //
    // The fallback is tram stops only: 13 bus-only stops on tram corridors carry a number for a tram stop that
    // no longer exists (Wellington St/Mt Alexander Rd "26-").
    const stopNumber =
      tram?.flagStopNo ??
      (modes.includes(String(RouteType.Tram))
        ? stopNumberOfName(gtfsName)
        : undefined);
    if (stopNumber) stopNumbers++;

    const stop: StopDetail = {
      id: row.stop_id,
      ...(name != null ? { name } : {}),
      ...((raw.stop_lat ?? raw.lat) != null
        ? { lat: raw.stop_lat ?? raw.lat }
        : {}),
      ...((raw.stop_lon ?? raw.lon) != null
        ? { lon: raw.stop_lon ?? raw.lon }
        : {}),
      ...(raw.feed != null ? { feed: raw.feed } : {}),
      ...(modes.length ? { modes } : {}),
      ...((raw.parent_station ?? raw.parentStation) != null
        ? { parentStation: raw.parent_station ?? raw.parentStation }
        : {}),
      ...((raw.platform_code ?? raw.platformCode) != null
        ? { platformCode: raw.platform_code ?? raw.platformCode }
        : {}),
      ...((raw.location_type ?? raw.locationType) != null
        ? { locationType: raw.location_type ?? raw.locationType }
        : {}),
      ...((raw.stop_code ?? raw.stopCode) != null
        ? { stopCode: raw.stop_code ?? raw.stopCode }
        : {}),
      ...((raw.wheelchair_boarding ?? raw.wheelchairBoarding) != null
        ? {
            wheelchairBoarding:
              raw.wheelchair_boarding ?? raw.wheelchairBoarding,
          }
        : {}),
      ...((raw.level_id ?? raw.levelId) != null
        ? { levelId: raw.level_id ?? raw.levelId }
        : {}),
      ...(url != null ? { url } : {}),
      ...(ptvId != null ? { ptvId } : {}),
      ...(direction != null ? { directionId: direction } : {}),
      ...(stopNumber ? { stopNumber } : {}),
    };
    update.run(JSON.stringify(stop), row.stop_id);
  }

  // Not in any feed, so written here, and rewritten every run so a StopNo that gains a GTFS stop doesn't
  // linger as a duplicate of it.
  const unmapped = unmappedTramStops();
  const insert = db.prepare(
    `INSERT OR REPLACE INTO stops (stop_id, parent_station, location_type, json)
     VALUES (?, NULL, NULL, ?)`,
  );
  const keep = new Set(unmapped.map((stop) => stop.id));
  for (const row of db
    .prepare(
      `SELECT stop_id FROM stops WHERE stop_id LIKE '${TT_STOP_PREFIX}%'`,
    )
    .all() as Array<{ stop_id: string }>)
    if (!keep.has(row.stop_id))
      db.prepare("DELETE FROM stops WHERE stop_id = ?").run(row.stop_id);
  for (const stop of unmapped)
    insert.run(stop.id, JSON.stringify(stop));

  db.exec("COMMIT");
  return {
    directions,
    ambiguous,
    ptvIds,
    stopNumbers,
    unmapped: unmapped.length,
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH);
  const started = Date.now();
  console.info(`Building derived stop fields in ${DB_PATH} …`);
  const { directions, ambiguous, ptvIds, stopNumbers, unmapped } =
    buildStopFields(db);
  db.close();
  console.info(
    `Done: ${directions} with a direction (${ambiguous} ambiguous), ${ptvIds} with a ptvId, ` +
      `${stopNumbers} with a stopNumber, ${unmapped} TramTracker-only, ` +
      `in ${((Date.now() - started) / 1000).toFixed(1)}s.`,
  );
}
