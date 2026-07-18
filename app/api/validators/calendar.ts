import { Calendar } from "@/types/gtfs";
import { Availability } from "@/types/gtfs/calendar";
import { assertDateString, assertEnum, assertUniqueId } from "../validator";

export function validateCalendar(data: Calendar[]): void {
  assertUniqueId(data, "service_id");
  assertEnum(data, "monday",    Availability);
  assertEnum(data, "tuesday",   Availability);
  assertEnum(data, "wednesday", Availability);
  assertEnum(data, "thursday",  Availability);
  assertEnum(data, "friday",    Availability);
  assertEnum(data, "saturday",  Availability);
  assertEnum(data, "sunday",    Availability);
  assertDateString(data, "start_date");
  assertDateString(data, "end_date");
}
