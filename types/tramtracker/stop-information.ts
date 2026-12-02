// GetStopInformation/{stopNo}: the raw facilities record for one StopNo. The app-facing view is
// `StopInfo` (./stop-info), merged across a GTFS stop's StopNo(s).
//
// The `Connecting*` strings are comma-separated route lists, null (not "") when the matching
// `HasConnecting*` flag is false, except `ConnectingBus`, which was a string in every sample.
export type TtStopInformation = {
  __type: string;
  CityDirection: string; // human text, e.g. "towards City"
  ConnectingBus: string;
  ConnectingTrains: string | null;
  ConnectingTrams: string | null;
  FlagStopNo: string;
  HasConnectingBuses: boolean;
  HasConnectingTrains: boolean;
  HasConnectingTrams: boolean;
  IsCityStop: boolean;
  IsEasyAccess: boolean;
  IsInFreeZone: boolean;
  IsPlatformStop: boolean;
  IsShelter: boolean;
  IsYTShelter: boolean;
  Latitude: number;
  Longitude: number;
  StopLength: number;
  StopName: string;
  Zones: string; // fare zones, e.g. "0,1"
};
