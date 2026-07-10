// One transport mode available from the PTV GTFS zip-of-zips (a numbered
// sub-feed). Shared between the server loader and the client.
export type ModeInfo = {
  feed: string; // PTV folder number, e.g. "2" for Metro Train
  label: string;
  color: string; // network colour (hex)
  routeCount: number;
};
