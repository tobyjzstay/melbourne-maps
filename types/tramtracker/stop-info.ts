import { RouteId } from "@/generated/route-ids";

// Merged TramTracker detail for a GTFS stop (accessibility, fare zone, shelter, connecting
// services, …), assembled across the stop's TramTracker StopNo(s) — a 2:1 mapping's two
// platforms are OR'd / maxed / unioned. Served by /api/tramtracker/stop-info; the panel
// displays whichever fields it needs.
export type StopInfo = {
  name: string;
  flagStopNo: string; // number on the physical stop flag/sign (from the first StopNo)
  lat: number; // from the first StopNo
  lon: number;
  cityDirection: string; // human text, e.g. "towards City" (from the first StopNo)
  cityStop: boolean; // within the CBD grid
  easyAccess: boolean; // certified accessible at any platform
  platformStop: boolean; // has a raised / level-access platform
  shelter: boolean; // a (non-Yarra-Trams) shelter at any platform
  ytShelter: boolean; // a Yarra Trams shelter at any platform
  freeZone: boolean; // inside the Free Tram Zone
  zones: string; // fare zones across the stop, e.g. "0,1"
  stopLength: number; // longest platform, metres
  trams: RouteId[]; // connecting routes as GTFS route_ids (route badge each)
  trains: RouteId[];
  buses: RouteId[];
  // Connecting railway stations as GTFS parent-station ids ("vic:rail:MCE"), badged alongside the
  // train lines above — `trains` lists the LINES that call at them, this is the interchange itself.
  stations: string[];
};
