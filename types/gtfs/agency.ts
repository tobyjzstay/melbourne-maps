import type {
  LanguageCode,
  Text,
  Timezone,
  UniqueId,
  Url,
} from "@/types/gtfs/common";

export interface Agency {
  agency_id?: UniqueId;
  agency_name: Text;
  agency_url: Url;
  agency_timezone: Timezone;
  agency_lang?: LanguageCode;
  agency_fare_url?: Url;
}
