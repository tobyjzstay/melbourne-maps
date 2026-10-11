export const dynamic = "force-dynamic";

import type { RouteId } from "@/generated/route-ids";
import type { Feed } from "@/types/feed";
import type { VehicleRecord, VehicleResponse } from "@/types/vehicles";
import { gzipJson } from "@/app/api/util";
import { getTimestamp } from "@/app/lib/timestamp";
import { vehicleSnapshot, vehiclesUnder } from "./snapshot";

// Where every vehicle is, narrowed to the slices a client is drawing. See types/vehicles.ts for the
// contract; this is the handler.
//
//   GET /api/vehicles?feeds=0,400                 → every tram and metro vehicle
//   GET /api/vehicles?routes=aus:vic:vic-03-57:   → one route's, for a deep link
//   GET /api/vehicles?…&pin=7006                  → and that vehicle, whatever the filter says
//
// It replaced three endpoints polled on three unsynchronised 15s timers — 112 KB a beat between
// them, for three overlapping answers the client then reconciled itself.
//
// STATELESS. No cursor, no held membership, no history: the response is the whole of what was asked
// for. See the contract for what that costs (about 1.9x the bytes) and what it buys.

const list = (raw: string | null) =>
  (raw ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const feeds = list(searchParams.get("feeds")) as Feed[];
  const routes = list(searchParams.get("routes")) as RouteId[];
  const pin = searchParams.get("pin");

  const snapshot = await vehicleSnapshot();

  // Deduped by id, because the slices may overlap — a route inside a subscribed mode is redundant,
  // not an error. Nothing has to be reconciled to make that safe; it is just a set.
  const vehicles = new Map<string, VehicleRecord>();
  for (const feed of feeds)
    for (const vehicle of vehiclesUnder(snapshot, `feed:${feed}`))
      vehicles.set(vehicle.id, vehicle);
  for (const route of routes)
    for (const vehicle of vehiclesUnder(snapshot, `route:${route}`))
      vehicles.set(vehicle.id, vehicle);

  // The pin bypasses the filter — a selected vehicle is drawn with its own mode switched off, and
  // selecting a search hit for a mode you are not showing has to keep working. It carries the
  // companion nothing else does, so it is sent beside the list rather than folded into it.
  // BY ID FIRST, THEN BY TRIP. The fallback is the handover: a ghost is pinned by its tripId, and when
  // a real vehicle starts reporting that trip the ghost is no longer emitted, so the id lookup misses
  // and the client was left holding a selection nothing answered to. Answering with the vehicle that
  // took the trip over hands the selection on instead of dropping it — and since the reply carries that
  // vehicle's own id, the client re-pins to it and stops asking about the trip. See snapshot.byTrip.
  const pinned = pin
    ? (snapshot.byId.get(pin) ?? snapshot.byTrip.get(pin))
    : undefined;

  console.info(
    getTimestamp(),
    request.method,
    200,
    request.url,
    `(${vehicles.size} vehicles${pinned ? " +pin" : ""})`,
  );
  return gzipJson({
    timestamp: snapshot.timestamp,
    ...(pinned ? { pinned } : {}),
    vehicles: [...vehicles.values()],
  } satisfies VehicleResponse);
}
