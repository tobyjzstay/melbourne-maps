import { CalendarDate } from "@/types/gtfs";
import { ExceptionType } from "@/types/gtfs/calendar-date";
import { assertDateString, assertEnum, assertText } from "../validator";

export function validateCalendarDates(data: CalendarDate[]): void {
  assertText(data, "service_id");
  assertDateString(data, "date");
  assertEnum(data, "exception_type", ExceptionType);
}
