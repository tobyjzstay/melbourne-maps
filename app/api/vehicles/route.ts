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
// Stateless: the response is the whole of what was asked for (see the contract for the byte cost).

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

  // Deduped by id: a route inside a subscribed mode is redundant, not an error.
  const vehicles = new Map<string, VehicleRecord>();
  for (const feed of feeds)
    for (const vehicle of vehiclesUnder(snapshot, `feed:${feed}`))
      vehicles.set(vehicle.id, vehicle);
  for (const route of routes)
    for (const vehicle of vehiclesUnder(snapshot, `route:${route}`))
      vehicles.set(vehicle.id, vehicle);

  // The pin bypasses the filter, so a selected vehicle survives its mode being switched off; it carries
  // the companion, so it is sent beside the list. By id, then by trip: a ghost is pinned by its tripId,
  // and once a real vehicle reports that trip the ghost is gone, so answering with the vehicle that
  // took over hands the selection on (the client re-pins to its id). See snapshot.byTrip.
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
