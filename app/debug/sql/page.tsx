"use client";

import React from "react";

// A read-only query box over the store, and a table of whatever comes back.
//
// Every other view answers one shaped question and costs a route and a page to add. Most questions about
// a dataset are asked once — which trams ran two routes in a day, how the score distribution looks, what
// the boards contributed per hour — and this is where those go. The connection is opened read only, so
// SQLite refuses writes outright.

type Payload = {
  columns: string[];
  error?: string;
  ms?: number;
  rows: Record<string, unknown>[];
  tables: { columns: string[]; name: string; rows: number }[];
  truncated?: boolean;
};

const EXAMPLES: { label: string; sql: string }[] = [
  {
    label: "runs and misses by route",
    sql: `select route_no, count(*) runs,
       sum(case when trip_id is null then 1 else 0 end) unmatched
  from trip_run
 where service_day = '20260905'
 group by route_no
 order by unmatched desc`,
  },
  {
    label: "trips claimed by more than one tram",
    sql: `select trip_id, count(distinct vehicle_no) trams, group_concat(distinct vehicle_no) which
  from trip_run
 where trip_id is not null and service_day = '20260905'
 group by trip_id
having trams > 1
 order by trams desc
 limit 50`,
  },
  {
    label: "where the calls came from, by hour",
    sql: `select strftime('%d %H', at/1000, 'unixepoch', '+10 hours') hour,
       sum(source = 'plan') from_plan,
       sum(source = 'board') from_board
  from call
 group by hour
 order by hour`,
  },
  {
    label: "trams that ran more than one route in a day",
    sql: `select service_day, vehicle_no, count(distinct route_no) routes,
       group_concat(distinct route_no) which
  from trip_run
 where service_day <> ''
 group by service_day, vehicle_no
having routes > 1
 order by routes desc, service_day
 limit 50`,
  },
];

export default function SqlPage() {
  const [sql, setSql] = React.useState(EXAMPLES[0].sql);
  const [data, setData] = React.useState<Payload | null>(null);
  const [loading, setLoading] = React.useState(false);

  const run = React.useCallback(async (query: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/debug/sql?q=${encodeURIComponent(query)}`);
      setData((await res.json()) as Payload);
    } finally {
      setLoading(false);
    }
  }, []);

  // The schema arrives with every response, including the empty first one. Deferred a tick so the first
  // render isn't setting state inside its own effect.
  React.useEffect(() => {
    const timer = setTimeout(() => void run(""), 0);
    return () => clearTimeout(timer);
  }, [run]);

  return (
    <main className="min-h-full bg-white p-6 font-sans text-sm text-black">
      <h1 className="text-lg font-semibold">Store query</h1>
      <p className="mt-1 max-w-3xl text-xs text-gray-600">
        Read-only SQL against `data/tram-history.sqlite` — the derived store,
        not the archive. For the questions that get asked once and don&apos;t
        deserve a page. The connection is opened read only, so a write is
        refused by SQLite itself; results are capped at 1,000 rows.
      </p>

      <div className="mt-3 flex flex-wrap gap-2 text-xs">
        {EXAMPLES.map((example) => (
          <button
            className="rounded border border-gray-300 px-2 py-1 hover:bg-gray-50"
            key={example.label}
            onClick={() => {
              setSql(example.sql);
              void run(example.sql);
            }}
            type="button"
          >
            {example.label}
          </button>
        ))}
      </div>

      <form
        className="mt-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(sql);
        }}
      >
        <textarea
          aria-label="SQL"
          className="w-full rounded border border-gray-300 p-2 font-mono text-xs"
          onChange={(e) => setSql(e.target.value)}
          // Ctrl/Cmd+Enter runs it, because a textarea's Enter belongs to the query.
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void run(sql);
            }
          }}
          rows={8}
          spellCheck={false}
          value={sql}
        />
        <div className="mt-2 flex flex-wrap items-center gap-3 text-xs">
          <button
            className="rounded bg-black px-3 py-1.5 text-white disabled:opacity-50"
            disabled={loading}
            type="submit"
          >
            {loading ? "Running…" : "Run (⌘⏎)"}
          </button>
          {data?.error && <span className="text-red-700">{data.error}</span>}
          {data && !data.error && data.columns.length > 0 && (
            <span className="text-gray-600">
              {data.rows.length} row(s) in {data.ms}ms
              {data.truncated ? " · capped at 1,000" : ""}
            </span>
          )}
        </div>
      </form>

      {data?.columns.length ? (
        <table className="mt-4 w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-gray-300 text-left">
              {data.columns.map((column) => (
                <th
                  className="py-1 pr-3 font-medium text-gray-600"
                  key={column}
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, index) => (
              <tr
                className="border-b border-gray-100 hover:bg-gray-50"
                key={index}
              >
                {data.columns.map((column) => (
                  <td className="py-1 pr-3 tabular-nums" key={column}>
                    {row[column] == null ? (
                      <span className="text-gray-400">null</span>
                    ) : (
                      String(row[column])
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}

      <h2 className="mt-8 text-base font-semibold">What&apos;s in there</h2>
      <div className="mt-2 grid gap-3 text-xs md:grid-cols-2">
        {data?.tables.map((table) => (
          <div className="rounded border border-gray-200 p-2" key={table.name}>
            <div className="font-medium">
              {table.name}
              <span className="ml-2 font-normal text-gray-600">
                {table.rows.toLocaleString("en-AU")} rows
              </span>
            </div>
            <div className="mt-1 font-mono text-[11px] text-gray-600">
              {table.columns.join(", ")}
            </div>
          </div>
        ))}
      </div>
    </main>
  );
}
