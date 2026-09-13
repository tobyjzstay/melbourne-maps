"use client";

import React from "react";

// Every trip the fleet ran, across a service day — the network-wide companion to /debug/vehicle, which
// shows one tram's.
//
// This is the tagging surface. A row is a claim the matcher made about a run that has finished, and the
// question for each is only ever "is that the right trip?". So the columns are the evidence for that and
// nothing else: what TramTracker said the tram was, what the matcher decided it was, and how far apart
// the two ended up.
//
// Filtering, sorting and paging are the server's job here, unlike the per-vehicle table. A service day is
// around 7,000 runs, which is too many to ship on every keystroke and far too many to render.

type Row = {
  deltaMs: number | null;
  destination: string;
  endAt: number;
  firstStop: string;
  gtfsHeadboard: string;
  lastStop: string;
  outOfOrder: number;
  routeNo: string;
  score: number | null;
  segments: number;
  serviceDay: string;
  shapeId: string | null;
  startAt: number;
  stops: number;
  tier: string | null;
  tripId: string | null;
  ttHeadboard: string;
  ttHeadsign: string;
  up: boolean | null;
  vehicleNo: number;
  via: string | null;
};

type Payload = {
  builtAt: number | null;
  days: { day: string; runs: number }[];
  now: number;
  page: number;
  routes: { route: string; runs: number }[];
  rows: Row[];
  size: number;
  total: number;
  vias: { runs: number; via: string }[];
};

const hhmm = (ms: number) =>
  new Date(ms).toLocaleTimeString("en-AU", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Australia/Melbourne",
  });

const mins = (ms: number) => `${Math.round(ms / 60_000)} min`;

const offset = (ms: number | null) =>
  ms == null
    ? "—"
    : `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}`;

/** A service day as a date, not the eight digits it is stored as. */
const dayLabel = (day: string) =>
  day.length === 8
    ? new Date(
        `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6)}T00:00:00+10:00`,
      ).toLocaleDateString("en-AU", {
        weekday: "short",
        day: "numeric",
        month: "short",
      })
    : day;

/** How a column is filtered. `text` is a contains box, `exact` a select of what the data actually holds,
 *  `bool` the three-way direction, `number` a min/max pair — in whatever unit the heading implies, which
 *  the API scales back to what is stored. */
type Filter =
  | { kind: "text" }
  | { kind: "exact"; options: "routes" | "vias" }
  | { kind: "bool" }
  | { kind: "number"; unit?: string };

/** Heading, the sort key the API knows it by, how the cell is drawn, and how the column filters. */
const COLUMNS: {
  cell: (row: Row) => React.ReactNode;
  className?: string;
  filter?: Filter;
  /** The key the API knows this column by for filtering; absent means the column can't be filtered. */
  filterKey?: string;
  label: string;
  sort: string;
}[] = [
  {
    label: "Route",
    sort: "route",
    filterKey: "route",
    filter: { kind: "exact", options: "routes" },
    className: "font-medium",
    cell: (row) => row.routeNo,
  },
  {
    label: "Tram",
    sort: "vehicle",
    filterKey: "vehicle",
    filter: { kind: "text" },
    className: "tabular-nums",
    cell: (row) => row.vehicleNo,
  },
  {
    label: "Headboard (TT)",
    sort: "headboard",
    filterKey: "ttHeadboard",
    filter: { kind: "text" },
    cell: (row) => row.ttHeadboard,
  },
  {
    label: "Headsign (TT)",
    sort: "headsign",
    filterKey: "ttHeadsign",
    filter: { kind: "text" },
    cell: (row) => row.ttHeadsign,
  },
  {
    label: "Direction",
    sort: "direction",
    filterKey: "direction",
    filter: { kind: "bool" },
    cell: (row) => (row.up == null ? "" : row.up ? "inbound" : "outbound"),
  },
  {
    label: "Shape",
    sort: "shape",
    filterKey: "shape",
    filter: { kind: "text" },
    className: "whitespace-nowrap text-gray-500",
    cell: (row) => row.shapeId ?? "",
  },
  {
    label: "Headboard (GTFS)",
    sort: "route",
    filterKey: "gtfsHeadboard",
    filter: { kind: "text" },
    className: "text-gray-500",
    cell: (row) => row.gtfsHeadboard,
  },
  {
    label: "Headsign (GTFS)",
    sort: "gtfsHeadsign",
    filterKey: "gtfsHeadsign",
    filter: { kind: "text" },
    cell: (row) => row.destination,
  },
  {
    label: "Trip",
    sort: "trip",
    filterKey: "trip",
    filter: { kind: "text" },
    className: "whitespace-nowrap tabular-nums",
    cell: (row) =>
      row.tripId ?? <span className="text-amber-800">no trip matched</span>,
  },
  {
    label: "Via",
    sort: "via",
    filterKey: "via",
    filter: { kind: "exact", options: "vias" },
    className: "text-gray-500",
    cell: (row) =>
      `${row.via ?? ""}${row.tier === "catalogue" ? " · catalogue" : ""}`,
  },
  { label: "From", sort: "from", cell: (row) => hhmm(row.startAt) },
  { label: "To", sort: "to", cell: (row) => hhmm(row.endAt) },
  {
    label: "Duration",
    sort: "duration",
    filterKey: "duration",
    filter: { kind: "number", unit: "min" },
    cell: (row) => mins(row.endAt - row.startAt),
  },
  {
    label: "Stops",
    sort: "stops",
    filterKey: "stops",
    filter: { kind: "number" },
    cell: (row) => (
      <>
        {row.stops}
        {row.segments > 1 ? (
          <span className="text-gray-500"> ({row.segments} pieces)</span>
        ) : null}
      </>
    ),
  },
  {
    label: "Off sched",
    sort: "offSched",
    filterKey: "offSched",
    filter: { kind: "number", unit: "min" },
    className: "tabular-nums",
    cell: (row) => offset(row.deltaMs),
  },
  {
    label: "Out of order",
    sort: "outOfOrder",
    filterKey: "outOfOrder",
    filter: { kind: "number" },
    cell: (row) =>
      row.outOfOrder ? (
        <span className="text-amber-800">{row.outOfOrder}</span>
      ) : (
        ""
      ),
  },
  {
    label: "First stop",
    sort: "firstStop",
    filterKey: "firstStop",
    filter: { kind: "text" },
    cell: (row) => row.firstStop,
  },
  {
    label: "Last stop",
    sort: "lastStop",
    filterKey: "lastStop",
    filter: { kind: "text" },
    cell: (row) => row.lastStop,
  },
];

export default function TripsPage() {
  const [day, setDay] = React.useState("");
  const [route, setRoute] = React.useState("");
  const [matched, setMatched] = React.useState("");
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState("from");
  const [dir, setDir] = React.useState<"asc" | "desc">("asc");
  const [page, setPage] = React.useState(0);
  /** Per-column filters, keyed exactly as the API knows them: `stops`, `offSched_min`, `direction`… */
  const [filters, setFilters] = React.useState<Record<string, string>>({});
  const [data, setData] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    const controller = new AbortController();
    // Debounced, because the search box refetches: a keystroke shouldn't queue a query.
    const timer = setTimeout(() => {
      setLoading(true);
      const search = new URLSearchParams({
        sort,
        dir,
        page: String(page),
        size: "100",
      });
      if (day) search.set("day", day);
      if (route) search.set("route", route);
      if (matched) search.set("matched", matched);
      if (query.trim()) search.set("q", query.trim());
      for (const [key, value] of Object.entries(filters))
        if (value.trim()) search.set(`f_${key}`, value.trim());
      fetch(`/api/debug/trips?${search}`, { signal: controller.signal })
        .then((res) => res.json())
        .then((json: Payload) => {
          setData(json);
          setError(null);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(String(e));
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [day, route, matched, query, sort, dir, page, filters]);

  // Any change to what is being asked for starts again at the first page; a change to the ordering
  // doesn't have to, but a page of results from a different filter would be meaningless.
  const change =
    <T,>(set: (value: T) => void) =>
    (value: T) => {
      set(value);
      setPage(0);
    };

  const setFilter = (key: string, value: string) => {
    setFilters((current) => ({ ...current, [key]: value }));
    setPage(0);
  };
  const active = Object.values(filters).filter((value) => value.trim()).length;
  const pages = data ? Math.ceil(data.total / data.size) : 0;

  return (
    <main className="min-h-full bg-white p-6 font-sans text-sm text-black">
      <h1 className="text-lg font-semibold">Fleet trips</h1>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Every trip the fleet ran on a service day, as the matcher makes of it. A
        row is a claim to judge: TramTracker&apos;s account of the tram on the
        left, the matcher&apos;s on the right, and how far apart they ended up.
        Built by `pnpm build:tram-runs` from the archive — the page only reads.
      </p>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        The day is a GTFS SERVICE day, not a calendar one. It runs past midnight
        and overlaps the next: 5 Sep&apos;s last trip arrived at 04:32 while 6
        Sep&apos;s first departed at 01:56, so a run belongs to the day of the
        trip it was matched to rather than the day its clock says.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Service day</span>
          <select
            aria-label="Service day"
            className="rounded border border-gray-300 px-2 py-1 text-xs"
            onChange={(e) => change(setDay)(e.target.value)}
            value={day}
          >
            <option value="">all days</option>
            {data?.days.map((option) => (
              <option key={option.day} value={option.day}>
                {dayLabel(option.day)} · {option.runs}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Route</span>
          <select
            aria-label="Route"
            className="rounded border border-gray-300 px-2 py-1 text-xs"
            onChange={(e) => change(setRoute)(e.target.value)}
            value={route}
          >
            <option value="">all routes</option>
            {data?.routes.map((option) => (
              <option key={option.route} value={option.route}>
                {option.route} · {option.runs}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Match</span>
          <select
            aria-label="Match"
            className="rounded border border-gray-300 px-2 py-1 text-xs"
            onChange={(e) => change(setMatched)(e.target.value)}
            value={matched}
          >
            <option value="">matched or not</option>
            <option value="yes">matched only</option>
            <option value="no">unmatched only</option>
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-xs text-gray-600">Search</span>
          <input
            aria-label="Search trips"
            className="w-72 rounded border border-gray-300 px-2 py-1 text-xs"
            onChange={(e) => change(setQuery)(e.target.value)}
            placeholder="tram, trip id, stop, destination…"
            value={query}
          />
        </label>
        {error && <span className="text-xs text-red-700">{error}</span>}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 text-xs text-gray-600">
        <span>
          {data ? `${data.total} trip(s)` : "…"}
          {loading ? " · loading" : ""}
          {data?.builtAt
            ? ` · built ${new Date(data.builtAt).toLocaleString("en-AU", { timeZone: "Australia/Melbourne" })}`
            : ""}
        </span>
        {active > 0 && (
          <button
            className="rounded border border-gray-300 px-2 py-0.5"
            onClick={() => {
              setFilters({});
              setPage(0);
            }}
            type="button"
          >
            clear {active} column filter{active > 1 ? "s" : ""}
          </button>
        )}
        {pages > 1 && (
          <span className="flex items-center gap-2">
            <button
              className="rounded border border-gray-300 px-2 py-0.5 disabled:opacity-40"
              disabled={page === 0}
              onClick={() => setPage((current) => current - 1)}
              type="button"
            >
              ←
            </button>
            page {page + 1} of {pages}
            <button
              className="rounded border border-gray-300 px-2 py-0.5 disabled:opacity-40"
              disabled={page + 1 >= pages}
              onClick={() => setPage((current) => current + 1)}
              type="button"
            >
              →
            </button>
          </span>
        )}
      </div>

      {data?.rows.length ? (
        <table className="mt-2 w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-gray-300 text-left">
              {COLUMNS.map((column) => {
                const active = sort === column.sort;
                return (
                  <th
                    aria-sort={
                      active
                        ? dir === "desc"
                          ? "descending"
                          : "ascending"
                        : "none"
                    }
                    className="py-1 pr-3 font-medium text-gray-600"
                    key={column.label}
                  >
                    <button
                      className="cursor-pointer hover:text-black"
                      onClick={() => {
                        setDir(active && dir === "asc" ? "desc" : "asc");
                        setSort(column.sort);
                        setPage(0);
                      }}
                      type="button"
                    >
                      {column.label}
                      <span className="text-gray-400">
                        {active ? (dir === "desc" ? " ↓" : " ↑") : ""}
                      </span>
                    </button>
                  </th>
                );
              })}
            </tr>
            {/* One control per column, in the column. A row of boxes under the headings reads as part of
                the table rather than as a form beside it, and every one of them narrows the same query the
                day selector and the search box do. */}
            <tr className="border-b border-gray-200 align-top">
              {COLUMNS.map((column) => (
                <th className="py-1 pr-3 font-normal" key={column.label}>
                  {column.filter?.kind === "text" && (
                    <input
                      aria-label={`Filter ${column.label}`}
                      className="w-full min-w-16 rounded border border-gray-200 px-1 py-0.5 text-xs"
                      onChange={(e) =>
                        setFilter(column.filterKey!, e.target.value)
                      }
                      placeholder="contains"
                      value={filters[column.filterKey!] ?? ""}
                    />
                  )}
                  {column.filter?.kind === "bool" && (
                    <select
                      aria-label={`Filter ${column.label}`}
                      className="w-full rounded border border-gray-200 px-1 py-0.5 text-xs"
                      onChange={(e) =>
                        setFilter(column.filterKey!, e.target.value)
                      }
                      value={filters[column.filterKey!] ?? ""}
                    >
                      <option value="">any</option>
                      <option value="inbound">inbound</option>
                      <option value="outbound">outbound</option>
                      <option value="unknown">unknown</option>
                    </select>
                  )}
                  {column.filter?.kind === "exact" && (
                    <select
                      aria-label={`Filter ${column.label}`}
                      className="w-full rounded border border-gray-200 px-1 py-0.5 text-xs"
                      onChange={(e) =>
                        setFilter(column.filterKey!, e.target.value)
                      }
                      value={filters[column.filterKey!] ?? ""}
                    >
                      <option value="">any</option>
                      {(column.filter.options === "routes"
                        ? (data?.routes ?? []).map((option) => option.route)
                        : (data?.vias ?? []).map((option) => option.via)
                      ).map((option) => (
                        <option key={option} value={option}>
                          {option}
                        </option>
                      ))}
                    </select>
                  )}
                  {column.filter?.kind === "number" && (
                    <span className="flex gap-1">
                      {(["min", "max"] as const).map((bound) => (
                        <input
                          aria-label={`${column.label} ${bound}`}
                          className="w-12 rounded border border-gray-200 px-1 py-0.5 text-xs"
                          inputMode="numeric"
                          key={bound}
                          onChange={(e) =>
                            setFilter(
                              `${column.filterKey}_${bound}`,
                              e.target.value,
                            )
                          }
                          placeholder={bound}
                          value={filters[`${column.filterKey}_${bound}`] ?? ""}
                        />
                      ))}
                    </span>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => (
              <tr
                className={`border-b border-gray-100 hover:bg-gray-50 ${
                  row.outOfOrder > 0 ? "bg-amber-50" : ""
                }`}
                key={`${row.vehicleNo}-${row.startAt}`}
              >
                {COLUMNS.map((column) => (
                  <td
                    className={`py-1 pr-3 ${column.className ?? ""}`}
                    key={column.label}
                  >
                    {column.cell(row)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div className="mt-3 text-xs text-gray-600">
          {loading
            ? "loading…"
            : "nothing here — run `pnpm build:tram-runs` if the store hasn't been built"}
        </div>
      )}
    </main>
  );
}
