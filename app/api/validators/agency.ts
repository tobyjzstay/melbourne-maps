import { Agency } from "@/types/gtfs";
import {
  assertLanguageCode,
  assertText,
  assertTimezone,
  assertUniqueId,
  assertUrl,
} from "../validator";

export function validateAgency(data: Agency[]): void {
  assertUniqueId(data, "agency_id", true); // optional: single-agency feeds may omit it
  assertText(data, "agency_name");
  assertUrl(data, "agency_url");
  assertTimezone(data, "agency_timezone");
  assertLanguageCode(data, "agency_lang", true);
  assertUrl(data, "agency_fare_url", true);
}
