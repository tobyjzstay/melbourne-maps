import { CalendarDate, ExceptionType } from "@/types/gtfs";
import { assertDateString, assertEnum, assertText } from "../validator";

export function validateCalendarDates(data: CalendarDate[]): void {
  assertText(data, "service_id");
  assertDateString(data, "date");
  assertEnum(data, "exception_type", ExceptionType);
}
