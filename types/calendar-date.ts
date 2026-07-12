import { Calendar } from "@/types/calendar";
import { DateString, Id } from "@/types/common";

export type CalendarDate = {
  service_id: Calendar["service_id"] | Id;
  date: DateString;
  exception_type: ExceptionType;
};

export enum ExceptionType {
  Added = 1,
  Removed = 2,
}
