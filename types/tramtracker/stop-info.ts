import { RouteId } from "@/generated/route-ids";
import { RouteType } from "@/types/gtfs";

// Merged TramTracker detail for a GTFS stop (accessibility, fare zone, shelter, connecting
// services, …), assembled across the stop's TramTracker StopNo(s) — a 2:1 mapping's two
// platforms are OR'd / maxed / unioned. Served by /api/tramtracker/stop-info; the panel
// displays whichever fields it needs.
export type StopInfo = {
  buses: RouteId[];
  cityDirection: string; // human text, e.g. "towards City" (from the first StopNo)
  cityStop: boolean; // within the CBD grid
  easyAccess: boolean; // certified accessible at any platform
  flagStopNo: string; // number on the physical stop flag/sign (from the first StopNo)
  freeZone: boolean; // inside the Free Tram Zone
  lat: number; // from the first StopNo
  lon: number;
  name: string;
  platformStop: boolean; // has a raised / level-access platform
  shelter: boolean; // a (non-Yarra-Trams) shelter at any platform
  // Connecting railway stations as GTFS parent-station ids ("vic:rail:MCE"), badged alongside the
  // train lines above — `trains` lists the LINES that call at them, this is the interchange itself.
  stations: string[];
  stopLength: number; // longest platform, metres
  trains: RouteId[];
  trams: RouteId[]; // connecting routes as GTFS route_ids (route badge each)
  // Connecting route NUMBERS that no GTFS route answers to — TramTracker lists bus 340 at Victoria Pde
  // & Nicholson St, say, and the feed has no such route. Carried rather than dropped so the panel can
  // still badge the service; with no route behind it, the badge doesn't lead anywhere (see IconBadge).
  unmatched: { number: string; routeType: RouteType }[];
  ytShelter: boolean; // a Yarra Trams shelter at any platform
  zones: string; // fare zones across the stop, e.g. "0,1"
};
