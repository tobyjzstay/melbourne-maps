import { Route } from "@/types/gtfs";
import { StopInfo } from "@/types/tramtracker";
import { Heading } from "../components/Heading";
import { Section } from "../components/Section";
import { BOX, Icon, SIZES } from "../route-icon";
import { routeZOrder } from "../util";

const gridCellWidth = Math.ceil(BOX.width * SIZES["sm"]);

// Connecting services at a stop, as route badges. trams/trains/buses are all GTFS route_ids
// (resolved server-side), so they resolve and render the same way — sorted into the canonical
// RouteId order (mode, then route number).
export function Connections({
  info,
  routeMap,
}: {
  info: StopInfo | null;
  routeMap: Map<string, Route> | null | undefined;
}) {
  if (!info) return null;

  const { buses, trains, trams } = info;

  const resolve = (ids: string[]) => ids.map((id) => routeMap?.get(id)).filter((route): route is Route => !!route);
  const routes = [...resolve(trams), ...resolve(trains), ...resolve(buses)].sort(
    (a, b) => routeZOrder(a.route_id) - routeZOrder(b.route_id),
  );
  if (routes.length === 0) return null;

  return (
    <Section>
      <Heading>Connections</Heading>
      <div
        className="grid gap-1"
        style={{
          gridTemplateColumns: `repeat(auto-fill, minmax(${gridCellWidth}px, 1fr))`,
        }}
      >
        {routes.map((route) => (
          <Icon key={route.route_id} route={route} size="sm" />
        ))}
      </div>
    </Section>
  );
}
