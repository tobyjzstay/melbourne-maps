import type {
  LanguageCode,
  Text,
  Timezone,
  UniqueId,
  Url,
} from "@/types/gtfs/common";

export interface Agency {
  agency_fare_url?: Url;
  agency_id?: UniqueId;
  agency_lang?: LanguageCode;
  agency_name: Text;
  agency_timezone: Timezone;
  agency_url: Url;
}
