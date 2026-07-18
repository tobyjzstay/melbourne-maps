import { Calendar } from "@/types/gtfs/calendar";
import { DateString, Id } from "@/types/gtfs/common";

export type CalendarDate = {
  service_id: Calendar["service_id"] | Id;
  date: DateString;
  exception_type: ExceptionType;
};

export enum ExceptionType {
  Added = 1,
  Removed = 2,
}
