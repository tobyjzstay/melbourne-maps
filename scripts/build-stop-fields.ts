/**
 * Fill the two stop fields that are ours rather than GTFS's:
 *
 *   directionId  — the one travel direction the trips calling there indicate, absent where they
 *                  disagree. GTFS carries direction on a TRIP, never on a stop. Drives the
 *                  Inbound/Outbound chip on a selected stop.
 *   ptvId        — the PTV Timetable API's id for the stop, lifted out of stop_url. A different
 *                  numbering from stop_id and many-to-one against it (a station's platforms share one).
 *                  Needed wherever PTV's answers are matched to ours by identity, not list order.
 *   stopNumber   — the number on a tram stop's flag, parsed from the GTFS name.
 *
 * It also NORMALISES the stored record: the stop's json goes in as a GTFS row and comes out as the app's
 * own `Stop` (types/stop.ts) — camelCase, GTFS's snake_case left behind with the feed it came from. Done
 * here rather than per request so /api/stops stays a concatenation of stored strings: normalising 28,884
 * stops on the way out would mean parsing and re-serialising the whole table on every cache miss.
 *
 * Both depend only on the static feed — no clock, no service day — so they can only change when a feed
 * is ingested. direction_id used to be computed per request against 15.7M stop_times rows, ~15 ms per
 * stop, uncached; one bulk pass does all 28k stops in ~15 s. ptv_id was re-parsed out of a 147-byte URL
 * every time anything wanted the 4-digit number inside it, on the server and in the browser.
 *
 *   tsx scripts/build-stop-fields.ts      (or: pnpm migrate:stop-fields)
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

/** The tram stop number out of a GTFS stop name. The feed writes it two ways — a "#45" suffix on 1,579
 *  stops and a "53A-" prefix on 54 inner-suburban ones — and both are the same number. The (?=\\D) guard
 *  on the prefix form keeps address ranges out ("166-180 Dohertys Rd"). */
const stopNumberOfName = (name: string | undefined): string | undefined =>
  name?.match(/#([A-Za-z0-9]+)\s*$/)?.[1] ??
  name?.match(/^(\d+[A-Za-z]?)-(?=\D)/)?.[1];

// …/stop/{id}/… → the id. The only definition of this parse; everything else reads the stored field.
const ptvIdOfUrl = (url: string | undefined): number | null => {
  const matched = /\/stop\/(\d+)\//.exec(url ?? "");
  return matched ? Number(matched[1]) : null;
};

/** GTFS stop_id → TramTracker's name for it, from the two offline stores the bridge is built on: the
 *  generated StopNo→stop_id map and the stop-info blob. Both are files, so this needs no network and no
 *  TramTracker — which matters, because the ingest has to produce the same stops whether or not the
 *  service is up. A stop mapped to several StopNos takes the first that has a name, as the runtime
 *  bridge did. Empty when the blob has not been built; stops then keep the feed's name. */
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
    return out; // not built yet — not an error, just no TramTracker detail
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

/** The stops TramTracker serves that the GTFS feed has no stop for, inserted as stops of our own.
 *
 *  There are about twenty. They are real — trams call at them and TramTracker predicts them — but the
 *  bridge (app/lib/tram-stops.ts) maps their StopNo to an explicit `null`, so nothing in the feed stands
 *  behind them. They used to reach the client down a parallel path of their own: their own endpoint,
 *  their own state, their own search indexing, their own map layer and their own selection shape. That
 *  is a lot of machinery for twenty records whose fields are a Stop's fields under other names.
 *
 *  Given an id they are simply stops. `tt:1297` is no stranger than `vic:rail:FSS`, which the feed's own
 *  namespace already contains — and the prefix says where the record came from, which matters because
 *  nothing in stop_times will ever reference it.
 *
 *  Derived from three FILES — the stop directory, the bridge, the stop-info blob — so the ingest needs
 *  no network and produces the same stops whether or not TramTracker is reachable. Any of them missing
 *  simply means no such stops, which is what a checkout that has not run the generators should see. */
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
  // Every (stop, route, direction, position) fact in one pass. `ends` gives each trip its own first and
  // last stop_sequence, which is what makes a stop's position on that trip knowable; a tram shape that
  // isn't the route's main variant is excluded, because a diversion's geometry is not evidence about
  // which way the stop faces.
  const rows = db
    .prepare(
      `WITH ends AS (SELECT trip_id, MIN(stop_sequence) mn, MAX(stop_sequence) mx
                       FROM stop_times GROUP BY trip_id)
       SELECT st.stop_id AS stop_id, r.route_id AS route_id, r.route_type AS route_type,
              r.short_name AS short_name, t.direction_id AS dir,
              CASE WHEN st.stop_sequence > e.mn AND st.stop_sequence < e.mx THEN 'T'
                   WHEN st.stop_sequence = e.mn THEN 'O' ELSE 'D' END AS pos
         FROM stop_times st
         JOIN ends e ON e.trip_id = st.trip_id
         JOIN trips t ON t.trip_id = st.trip_id
         JOIN routes r ON r.route_id = t.route_id
         LEFT JOIN shapes sh ON sh.shape_id = t.shape_id
        WHERE t.direction_id IN (0, 1)
          AND r.short_name NOT IN (${DIRECTION_LOOP_ROUTES.map(() => "?").join(",")})
          AND NOT (r.route_type = ${RouteType.Tram} AND (sh.kind IS NULL OR sh.kind != 'main'))
        GROUP BY st.stop_id, r.route_id, t.direction_id, pos`,
    )
    .all(...DIRECTION_LOOP_ROUTES) as Row[];

  const tramDetail = tramDetailByStopId();

  const byStop = new Map<string, StopDirectionRow[]>();
  for (const row of rows) {
    // The per-stop exclusion is applied here rather than in SQL: it is a fact about one stop, not a
    // filter over the table.
    if (DIRECTION_ROUTE_EXCLUSIONS[row.stop_id] === String(row.short_name))
      continue;
    let bucket = byStop.get(row.stop_id);
    if (!bucket) byStop.set(row.stop_id, (bucket = []));
    bucket.push(row);
  }

  // One write pass over every stop: parse the stored GTFS row, attach what we derived, and write the
  // app's own shape back. Idempotent — a re-run reads its own output, so every read below accepts
  // either spelling and the deletes take a stale field away rather than leaving two.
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

    // TramTracker's name wins where it has one — the "A & B" form the stop's own sign uses, against the
    // feed's "A/B #n". Resolved HERE so the payload carries one name: the client used to fetch the
    // TramTracker names separately and merge them over the top, which meant two names on every stop and
    // a debug toggle to choose between them. `stopNumber` is parsed from the FEED's name below, before
    // this replaces it, because that is the version with the number in it.
    const gtfsName = raw.stop_name ?? raw.name;
    const tram = tramDetail.get(row.stop_id);
    const name = tram?.name ?? gtfsName;
    const modes = raw.modes ?? [];
    // TramTracker's flag number FIRST, the feed's "#45" only as a fallback. Both state the same number
    // and they agree on 1,635 of 1,640 mapped stops — but the feed's lives inside the name, and this
    // pass REPLACES that name with TramTracker's, which has no number in it. Parsing the name alone was
    // therefore not idempotent: the first run found 1,620 numbers and the second found one, because by
    // then it was reading back its own output. The blob does not move under us.
    //
    // The fallback is TRAM STOPS ONLY. 13 bus-only stops on tram corridors carry a number in their name
    // for a tram stop that no longer exists — Wellington St/Mt Alexander Rd is "26-", but no tram calls
    // there and TramTracker has no stop 26 to match it, which is exactly why it has no flag number here.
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

  // TramTracker's own stops, as stops. Written here rather than by the ingest's feed loop because they
  // are not in any feed — and rewritten on every run, so a StopNo that gains a GTFS stop stops being one
  // of these rather than lingering as a duplicate of it.
  const unmapped = unmappedTramStops();
  const insert = db.prepare(
    `INSERT OR REPLACE INTO stops (stop_id, stop_name, stop_lat, stop_lon, parent_station, location_type, feed, json)
     VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)`,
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
    insert.run(
      stop.id,
      stop.name ?? null,
      stop.lat ?? null,
      stop.lon ?? null,
      stop.feed ?? null,
      JSON.stringify(stop),
    );

  db.exec("COMMIT");
  return {
    directions,
    ambiguous,
    ptvIds,
    stopNumbers,
    unmapped: unmapped.length,
  };
}

// CLI: run directly against the built DB.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const db = new DatabaseSync(DB_PATH); // read-write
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
