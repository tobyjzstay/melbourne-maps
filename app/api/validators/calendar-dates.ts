import { CalendarDate } from "@/types";
import { ExceptionType } from "@/types/calendar-date";
import { assertDateString, assertEnum, assertText } from "../validator";

export function validateCalendarDates(data: CalendarDate[]): void {
  assertText(data, "service_id");
  assertDateString(data, "date");
  assertEnum(data, "exception_type", ExceptionType);
}
